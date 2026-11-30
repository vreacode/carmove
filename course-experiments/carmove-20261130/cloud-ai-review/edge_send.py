"""One-shot capture/inference/upload on the car; no monitor or motion API calls."""
import argparse
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import time
import uuid


def save(path, value):
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2)+'\n', encoding='utf-8')


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--url', required=True)
    parser.add_argument('--token-file', type=Path, required=True)
    parser.add_argument('--result-dir', type=Path, required=True)
    parser.add_argument('--runtime', type=Path, default=Path('/home/nvidia/carmove_depth_adapter_20261128'))
    parser.add_argument('--source', default='rtsp://10.16.16.10:8554/video1')
    parser.add_argument('--replay-json', type=Path)
    parser.add_argument('--image-file', type=Path, help='retry inference on a fresh frame already saved by this experiment')
    parser.add_argument('--delay', type=int, default=0)
    parser.add_argument('--prepare-only', action='store_true', help='capture/infer only; evidence will be transferred by SCP')
    args = parser.parse_args()
    args.result_dir.mkdir(parents=True, exist_ok=False)
    result = {'passed':False, 'operator':'Codex executed; physical scene supplied by user',
              'started_at':datetime.now(timezone.utc).isoformat(), 'url':args.url,
              'mode':'historical-real-candidate-replay' if args.replay_json else 'fresh-live-capture'}
    try:
        import requests
        session = requests.Session()
        session.trust_env = False
        session.headers['X-Course-Token'] = args.token_file.read_text().strip()
        if not args.prepare_only:
            session.get(args.url+'/health', timeout=5).raise_for_status()
        if args.delay:
            time.sleep(args.delay)
        total_start = time.perf_counter()
        if args.replay_json:
            meta = json.loads(args.replay_json.read_text('utf-8'))
            jpeg = args.replay_json.with_suffix('.jpg').read_bytes()
        else:
            os.environ['OPENCV_FFMPEG_CAPTURE_OPTIONS'] = 'rtsp_transport;tcp'
            import cv2
            if args.image_file:
                frame = cv2.imread(str(args.image_file))
                ok, capture = frame is not None, None
            elif args.source.startswith('http') and args.source.endswith('.jpg'):
                response = session.get(args.source, timeout=10)
                response.raise_for_status()
                frame = cv2.imdecode(__import__('numpy').frombuffer(response.content, dtype='uint8'), cv2.IMREAD_COLOR)
                ok = frame is not None
                capture = None
            elif args.source.isdigit():
                capture = cv2.VideoCapture(int(args.source), cv2.CAP_V4L2)
                capture.set(cv2.CAP_PROP_FRAME_WIDTH, 640)
                capture.set(cv2.CAP_PROP_FRAME_HEIGHT, 480)
            else:
                capture = cv2.VideoCapture(args.source, cv2.CAP_FFMPEG,
                    [cv2.CAP_PROP_OPEN_TIMEOUT_MSEC,10000,cv2.CAP_PROP_READ_TIMEOUT_MSEC,10000])
            try:
                if capture is not None:
                    ok, frame = capture.read()
            finally:
                if capture is not None:
                    capture.release()
            if not ok:
                raise RuntimeError('live RTSP capture failed')
            ok, buffer = cv2.imencode('.jpg', frame, [cv2.IMWRITE_JPEG_QUALITY,95])
            if not ok:
                raise RuntimeError('JPEG encoding failed')
            jpeg = buffer.tobytes()
            (args.result_dir/'evidence.jpg').write_bytes(jpeg)
            capture_at = (datetime.fromtimestamp(args.image_file.stat().st_mtime,timezone.utc)
                          if args.image_file else datetime.now(timezone.utc))
            if args.image_file:
                result['frame_reused_from'] = str(args.image_file)
            from yolo_inference import HelmetModel
            model = HelmetModel(args.runtime/'helmet.pt', args.runtime)
            infer_start = time.perf_counter()
            detections = model.predict(jpeg)
            result['edge_inference_ms'] = round((time.perf_counter()-infer_start)*1000,3)
            result['edge_model'] = model.info
            result['all_edge_detections'] = detections
            candidates = [d for d in detections if d['label']=='head']
            if not candidates:
                raise RuntimeError('no head candidate in this fresh image; not an alarm test pass')
            meta = {'timestamp':capture_at.strftime('%Y%m%d_%H%M%S_%f'),
                    'captured_at':capture_at.isoformat(),
                    'events':[max(candidates, key=lambda d:d['conf'])]}
        meta['event_id'] = 'car-' + uuid.uuid4().hex
        meta['source_kind'] = result['mode']
        (args.result_dir/'evidence.jpg').write_bytes(jpeg)
        save(args.result_dir/'edge.json', meta)
        if args.prepare_only:
            result.update(event_id=meta['event_id'], edge=meta['events'][0],
                stage='candidate_prepared_not_yet_reviewed',
                capture_to_candidate_ms=round((time.perf_counter()-total_start)*1000,3))
            print(json.dumps(result,ensure_ascii=False,indent=2),flush=True)
            return
        start = time.perf_counter()
        response = session.post(args.url+'/events/candidates',
            data={'candidate':json.dumps(meta)},
            files={'image':('evidence.jpg',jpeg,'image/jpeg')}, timeout=90)
        result['http_status'] = response.status_code
        response.raise_for_status()
        reviewed = response.json()
        save(args.result_dir/'cloud-response.json', reviewed)
        readback = session.get(args.url+'/alerts', timeout=10)
        readback.raise_for_status()
        rows = readback.json()['items']
        receipt = session.get(args.url+'/reviews/'+meta['event_id'], timeout=10)
        receipt.raise_for_status()
        result['candidate_to_readback_ms'] = round((time.perf_counter()-start)*1000,3)
        result['capture_to_readback_ms_including_model_load'] = round((time.perf_counter()-total_start)*1000,3)
        save(args.result_dir/'cloud-readback.json', {'items':rows,'review':receipt.json()})
        matching = [r for r in rows if r['id']==reviewed['alert_id']]
        expected_alarm = reviewed['review']['conclusion']=='confirmed'
        result.update(event_id=meta['event_id'], edge=meta['events'][0],
            cloud_review=reviewed['review'], cloud_model=reviewed['model'],
            inference_ms=reviewed['inference_ms'], server_ms=reviewed['server_ms'],
            alert_id=reviewed['alert_id'], matching_alerts=len(matching),
            image_matches=hashlib.sha256(jpeg).hexdigest()==reviewed['image_sha256'],
            event_readback_matches=receipt.json()['request_sha256']==reviewed['request_sha256'])
        target = reviewed['review']['target']
        result['stored_fields_match'] = (not expected_alarm or (len(matching)==1
            and matching[0]['label']==target['label']
            and abs(matching[0]['confidence']-target['conf']) < 1e-6
            and matching[0]['source_timestamp']==meta['timestamp']
            and matching[0]['review_mode']=='auto'))
        result['latency_target_ms'] = 2000
        result['timeliness_passed'] = result['candidate_to_readback_ms'] <= 2000
        result['passed'] = (result['image_matches'] and result['event_readback_matches']
                            and result['stored_fields_match']
                            and len(matching)==(1 if expected_alarm else 0))
        print(json.dumps(result,ensure_ascii=False,indent=2), flush=True)
    except Exception as exc:
        result['error'] = type(exc).__name__+': '+str(exc)
        print('NOT PASSED: '+result['error'], flush=True)
    finally:
        result['finished_at'] = datetime.now(timezone.utc).isoformat()
        save(args.result_dir/'result.json', result)
    raise SystemExit(0 if result['passed'] else 1)


if __name__=='__main__':
    main()
