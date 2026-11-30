"""Standalone coursework review service. Never opens the vehicle's live store."""
import argparse
from contextlib import closing, contextmanager
from datetime import datetime, timezone
import hashlib
import io
import json
import math
import os
from pathlib import Path
import re
import secrets
import sqlite3
import sys
import threading
import time
from PIL import Image

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT.parent / 'depth_camera_adapter'))
from dashboard_platform.agent.alerts import AlertStore


def save(path, value):
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')


def overlap(a, b):
    area = lambda r: max(0, r[2]-r[0]) * max(0, r[3]-r[1])
    intersection = area([max(a[0], b[0]), max(a[1], b[1]), min(a[2], b[2]), min(a[3], b[3])])
    return intersection / max(area(a)+area(b)-intersection, 1)


def decide(edge, detections):
    matched = [d for d in detections if overlap(edge['bbox'], d['bbox']) >= .2]
    heads = [d for d in matched if d['label']=='head' and d['conf'] >= .6]
    helmets = [d for d in matched if d['label']=='helmet' and d['conf'] >= .6]
    # A helmet elsewhere in the image cannot clear this person's candidate.
    if heads and not helmets:
        conclusion, target = 'confirmed', max(heads, key=lambda d:d['conf'])
    elif helmets and not heads:
        conclusion, target = 'dismissed', max(helmets, key=lambda d:d['conf'])
    else:
        conclusion = 'needs_review'
        target = max(matched, key=lambda d:d['conf']) if matched else None
    return {'conclusion':conclusion, 'label':target['label'] if target else 'unknown',
            'confidence':target['conf'] if target else None, 'target':target,
            'matched':matched, 'detections':detections,
            'rule':'same-region IoU>=0.20; confidence>=0.60; conflicting/missing evidence needs human review'}


class ClosedStore(AlertStore):
    @contextmanager
    def _connect(self):
        with closing(super()._connect()) as connection:
            with connection:
                yield connection


class ReviewEngine:
    def __init__(self, root, detector, model_info):
        self.root = Path(root)
        self.root.mkdir(parents=True, exist_ok=True)
        self.store = ClosedStore(self.root / 'test_store', confidence_threshold=.60)
        self.detector, self.model_info = detector, model_info
        self.lock = threading.Lock()

    def rows(self):
        with closing(sqlite3.connect(self.store.database_path)) as db:
            db.row_factory = sqlite3.Row
            return [dict(r) for r in db.execute('SELECT * FROM alerts ORDER BY registered_at')]

    def process(self, meta, jpeg):
        started = time.perf_counter()
        if not isinstance(meta, dict) or not re.fullmatch(r'[A-Za-z0-9_-]{1,80}', str(meta.get('event_id',''))):
            raise ValueError('invalid event_id')
        if not 4 <= len(jpeg) <= 5*1024*1024:
            raise ValueError('JPEG must be 4 bytes to 5 MiB')
        try:
            with Image.open(io.BytesIO(jpeg)) as image:
                if image.format != 'JPEG' or image.width*image.height > 16000000:
                    raise ValueError('invalid image format/size')
                dimensions = image.size
                image.verify()
        except Exception as exc:
            raise ValueError('JPEG decode validation failed') from exc
        events = meta.get('events')
        if not isinstance(events, list) or len(events) != 1:
            raise ValueError('send one tracked candidate per request')
        edge = events[0]
        if not isinstance(edge, dict):
            raise ValueError('invalid candidate object')
        bbox = edge.get('bbox', [])
        conf = edge.get('conf')
        if (edge.get('label') != 'head' or isinstance(conf,bool) or not isinstance(conf,(int,float))
                or not math.isfinite(conf) or not 0 <= conf <= 1 or len(bbox)!=4
                or any(isinstance(v,bool) or not isinstance(v,(int,float)) or not math.isfinite(v) for v in bbox)
                or not 0 <= bbox[0] < bbox[2] <= dimensions[0]
                or not 0 <= bbox[1] < bbox[3] <= dimensions[1]):
            raise ValueError('invalid edge head candidate')
        AlertStore._timestamp(meta.get('timestamp'))
        request_sha = hashlib.sha256(json.dumps(meta, sort_keys=True).encode()+jpeg).hexdigest()
        event_dir = self.root / meta['event_id']
        with self.lock:
            if (event_dir / 'review.json').exists():
                previous = json.loads((event_dir / 'review.json').read_text('utf-8'))
                if previous['request_sha256'] != request_sha:
                    raise ValueError('event_id reused with different evidence')
                return {**previous, 'replayed':True}
            event_dir.mkdir(exist_ok=True)
            save(event_dir / 'edge.json', meta)
            (event_dir / 'evidence.jpg').write_bytes(jpeg)
            inference_start = time.perf_counter()
            detections = self.detector(jpeg)  # receives image only, never the edge label/confidence
            inference_ms = (time.perf_counter()-inference_start)*1000
            review = decide(edge, detections)
            receipt = None
            if review['conclusion'] == 'confirmed':
                target = review['target']
                receipt = self.store.ingest({'timestamp':meta['timestamp'], 'events':[target]}, jpeg)
            result = {'event_id':meta['event_id'], 'received_at':datetime.now(timezone.utc).isoformat(),
                      'request_sha256':request_sha, 'image_sha256':hashlib.sha256(jpeg).hexdigest(),
                      'edge':meta, 'model':self.model_info, 'review':review, 'receipt':receipt,
                      'alert_id':receipt['items'][0]['id'] if receipt else None,
                      'inference_ms':round(inference_ms,3),
                      'server_ms':round((time.perf_counter()-started)*1000,3), 'replayed':False}
            save(event_dir / 'review.json', result)
            return result


def make_app(engine, token):
    from fastapi import FastAPI, Depends, File, Form, Header, HTTPException, UploadFile
    app = FastAPI(title='CarMove independent AI review coursework')
    def authorized(x_course_token: str = Header(default='')):
        if not secrets.compare_digest(x_course_token, token):
            raise HTTPException(401, 'invalid course token')

    @app.get('/health')
    def health():
        return {'ready':True, 'model':engine.model_info, 'isolated_test_store':True}

    @app.post('/events/candidates', dependencies=[Depends(authorized)])
    def review(candidate: str = Form(...), image: UploadFile = File(...)):
        try:
            if len(candidate) > 16384:
                raise ValueError('metadata too large')
            return engine.process(json.loads(candidate), image.file.read(5*1024*1024+1))
        except ValueError as exc:
            raise HTTPException(400, str(exc)) from exc

    @app.get('/alerts', dependencies=[Depends(authorized)])
    def alerts():
        return {'items':engine.rows()}

    @app.get('/reviews/{event_id}', dependencies=[Depends(authorized)])
    def result(event_id: str):
        if not re.fullmatch(r'[A-Za-z0-9_-]{1,80}', event_id):
            raise HTTPException(400, 'invalid event_id')
        path = engine.root / event_id / 'review.json'
        if not path.is_file():
            raise HTTPException(404, 'not found')
        return json.loads(path.read_text('utf-8'))
    return app


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--host', default='127.0.0.1')
    parser.add_argument('--port', type=int, default=8765)
    parser.add_argument('--result-dir', type=Path, required=True)
    parser.add_argument('--mode', choices=['real','simulated'], default='real')
    args = parser.parse_args()
    args.result_dir.mkdir(parents=True, exist_ok=False)
    if args.mode == 'real':
        from yolo_inference import HelmetModel
        model = HelmetModel(ROOT / 'helmet.pt', ROOT / 'yolov5_runtime')
        detector, model_info = model.predict, model.info
    else:
        # Explicit fixed fixture. It is not image recognition or real AI inference.
        detector = lambda _: [{'label':'head','conf':.85,'bbox':[10,10,80,100]}]
        model_info = {'mode':'simulated-fixed-fixture', 'warning':'does not recognize image content'}
    token = secrets.token_urlsafe(24)
    (args.result_dir / 'access-token.txt').write_text(token, encoding='ascii')
    engine = ReviewEngine(args.result_dir, detector, model_info)
    save(args.result_dir / 'service.json', {'started_at':datetime.now(timezone.utc).isoformat(),
        'host':args.host, 'port':args.port, 'model':model_info,
        'store_source_sha256':hashlib.sha256(Path(sys.modules[AlertStore.__module__].__file__).read_bytes()).hexdigest()})
    import uvicorn
    uvicorn.run(make_app(engine, token), host=args.host, port=args.port, workers=1)


if __name__ == '__main__':
    main()
