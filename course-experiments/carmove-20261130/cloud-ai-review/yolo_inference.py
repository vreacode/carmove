"""Reuse the vehicle's trusted YOLOv5 code and helmet.pt in a separate process."""
import hashlib
import os
from pathlib import Path
import pathlib
import sys


class HelmetModel:
    def __init__(self, weights, runtime):
        os.environ['YOLOv5_AUTOINSTALL'] = 'false'
        sys.path.insert(0, str(runtime))
        import torch
        import cv2
        import numpy as np
        from models.experimental import attempt_load
        from utils.augmentations import letterbox
        from utils.general import non_max_suppression, scale_boxes
        self.torch, self.cv2, self.np = torch, cv2, np
        self.letterbox, self.nms, self.scale = letterbox, non_max_suppression, scale_boxes
        # Trusted existing course checkpoint contains a POSIX path; scoped to this process.
        if os.name == 'nt':
            pathlib.PosixPath = pathlib.WindowsPath
        else:
            pathlib.WindowsPath = pathlib.PosixPath
        torch.set_num_threads(4)
        self.model = attempt_load(str(weights), device=torch.device('cpu'), fuse=True).float().eval()
        self.names = self.model.names
        self.info = {'mode':'real-yolov5-cpu', 'weights':'helmet.pt',
                     'weights_sha256':hashlib.sha256(Path(weights).read_bytes()).hexdigest(),
                     'classes':self.names, 'torch':torch.__version__, 'img_size':640,
                     'detection_threshold':.25, 'alert_threshold':.60}
        with torch.inference_mode():
            self.model(torch.zeros(1,3,640,640))

    def predict(self, jpeg):
        torch, cv2, np = self.torch, self.cv2, self.np
        frame = cv2.imdecode(np.frombuffer(jpeg, dtype=np.uint8), cv2.IMREAD_COLOR)
        if frame is None:
            raise ValueError('cannot decode JPEG')
        image = self.letterbox(frame, 640, stride=32, auto=False)[0]
        image = np.ascontiguousarray(image[:,:,::-1].transpose(2,0,1))
        tensor = torch.from_numpy(image).float().unsqueeze(0)/255
        with torch.inference_mode():
            prediction = self.model(tensor)[0]
            detections = self.nms(prediction, .25, .45)[0]
        detections = detections.clone()
        output = []
        if len(detections):
            detections[:,:4] = self.scale(tensor.shape[2:], detections[:,:4], frame.shape).round()
            for *bbox, conf, cls in detections.tolist():
                label = self.names[int(cls)]
                if label in ('head','helmet'):
                    output.append({'label':label, 'conf':float(conf), 'bbox':bbox})
        return output
