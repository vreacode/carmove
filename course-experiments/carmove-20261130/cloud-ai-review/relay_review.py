"""Transfer real car evidence through existing P2WLAN SSH, then call FastAPI.

This is an explicit SCP-to-local-HTTP bridge, not a successful car HTTP push.
"""
import argparse
from datetime import datetime, timezone
import hashlib
import json
from pathlib import Path
import subprocess
import time
import requests


def save(path, value):
    path.write_text(json.dumps(value,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--remote', required=True, help='absolute car directory containing edge.json/evidence.jpg/result.json')
    parser.add_argument('--host', default='nvidia@10.21.5.4')
    parser.add_argument('--url', default='http://10.21.5.2:8765')
    parser.add_argument('--service-dir', type=Path, required=True)
    parser.add_argument('--result-dir', type=Path, required=True)
    args = parser.parse_args()
    args.result_dir.mkdir(parents=True, exist_ok=False)
    result = {'started_at':datetime.now(timezone.utc).isoformat(), 'passed':False,
              'operator':'Codex; 成员1配合现场站位与网络',
              'transport':'real P2WLAN SSH/SCP, then PC-local HTTP multipart to independent FastAPI',
              'direct_car_http_push':'not verified; TCP connection timed out despite temporary allow rule',
              'source_host':args.host, 'source_directory':args.remote, 'review_url':args.url}
    try:
        session = requests.Session()
        session.trust_env = False
        session.headers['X-Course-Token'] = (args.service_dir/'access-token.txt').read_text().strip()
        session.get(args.url+'/health',timeout=5).raise_for_status()
        transfer_start = time.perf_counter()
        sources = [args.host+':'+args.remote+'/'+n for n in ('edge.json','evidence.jpg','result.json')]
        command = ['scp','-q','-o','BatchMode=yes','-o','ConnectTimeout=5',*sources,str(args.result_dir)]
        completed = subprocess.run(command, capture_output=True,text=True,timeout=40)
        (args.result_dir/'transfer.log').write_text(completed.stdout+completed.stderr,encoding='utf-8')
        completed.check_returncode()
        result['scp_ms'] = round((time.perf_counter()-transfer_start)*1000,3)
        edge = json.loads((args.result_dir/'edge.json').read_text('utf-8'))
        prepared = json.loads((args.result_dir/'result.json').read_text('utf-8'))
        (args.result_dir/'result.json').rename(args.result_dir/'edge-prepared.json')
        jpeg = (args.result_dir/'evidence.jpg').read_bytes()
        http_start = time.perf_counter()
        response = session.post(args.url+'/events/candidates',data={'candidate':json.dumps(edge)},
            files={'image':('evidence.jpg',jpeg,'image/jpeg')}, timeout=60)
        result['http_status'] = response.status_code
        (args.result_dir/'http-response.txt').write_text(response.text,encoding='utf-8')
        response.raise_for_status()
        review = response.json()
        readback = session.get(args.url+'/alerts',timeout=10)
        readback.raise_for_status()
        receipt = session.get(args.url+'/reviews/'+edge['event_id'],timeout=10)
        receipt.raise_for_status()
        rows = readback.json()['items']
        result['pc_http_review_readback_ms'] = round((time.perf_counter()-http_start)*1000,3)
        result['transfer_review_readback_ms'] = round((time.perf_counter()-transfer_start)*1000,3)
        save(args.result_dir/'cloud-response.json',review)
        save(args.result_dir/'cloud-readback.json', {'alerts':rows,'review':receipt.json()})
        matching = [r for r in rows if r['id']==review['alert_id']]
        expected = {'conclusion':'confirmed', 'label':'head', 'alert_rows':1, 'review_mode':'auto'}
        actual = {'conclusion':review['review']['conclusion'], 'label':review['review']['label'],
                  'alert_rows':len(matching), 'review_mode':matching[0]['review_mode'] if matching else None}
        target = review['review']['target']
        result.update(event_id=edge['event_id'], captured_at=edge.get('captured_at'),
            edge=edge['events'][0], edge_model=prepared.get('edge_model'),
            edge_inference_ms=prepared.get('edge_inference_ms'),
            edge_prepare_ms=prepared.get('capture_to_candidate_ms'),
            reused_current_capture=prepared.get('frame_reused_from'),
            cloud=review['review'], cloud_model=review['model'],
            cloud_inference_ms=review['inference_ms'], server_ms=review['server_ms'],
            alert_id=review['alert_id'], expected=expected, actual=actual,
            image_matches=hashlib.sha256(jpeg).hexdigest()==review['image_sha256'],
            stored_confidence_matches=bool(matching and target and abs(matching[0]['confidence']-target['conf'])<1e-6),
            event_readback_matches=receipt.json()['request_sha256']==review['request_sha256'])
        # The prepared candidate was transferred after troubleshooting, not live-forwarded.
        captured = datetime.fromisoformat(edge['captured_at'])
        result['capture_to_result_wall_ms_including_troubleshooting'] = round(
            (datetime.now(timezone.utc)-captured).total_seconds()*1000,3)
        result['latency_target_ms'] = 2000
        result['transfer_timeliness_passed'] = result['transfer_review_readback_ms']<=2000
        result['passed'] = (expected==actual and result['image_matches'] and
                            result['stored_confidence_matches'] and result['event_readback_matches'])
    except Exception as exc:
        result['error'] = type(exc).__name__+': '+str(exc)
    finally:
        result['finished_at'] = datetime.now(timezone.utc).isoformat()
        save(args.result_dir/'result.json',result)
        print(json.dumps(result,ensure_ascii=False,indent=2),flush=True)
    raise SystemExit(0 if result['passed'] else 1)


if __name__=='__main__':
    main()
