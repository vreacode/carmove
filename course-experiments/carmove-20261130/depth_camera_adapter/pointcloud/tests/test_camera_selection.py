"""回归：D435i 的 by-id 链接可能指向深度流，必须按采集格式找彩色流。"""
import importlib.util
from pathlib import Path
import unittest

ROOT=Path(__file__).resolve().parents[2]
spec=importlib.util.spec_from_file_location('camera_rgb_bridge',ROOT/'camera_rgb_bridge.py')
camera=importlib.util.module_from_spec(spec)
spec.loader.exec_module(camera)


class ColorSelectionTests(unittest.TestCase):
    def choose(self,candidates):
        choose=getattr(camera,'choose_color_device',None)
        self.assertTrue(callable(choose),'尚未按格式识别彩色相机')
        return choose(candidates)

    def test_realsense_color_selected_instead_of_depth_and_infrared(self):
        candidates=[(Path('/dev/video0'),'Intel RealSense Depth Camera',"[0]: 'Z16 ' (16-bit Depth)"),
                    (Path('/dev/video2'),'Intel RealSense Depth Camera',"[0]: 'GREY' [1]: 'UYVY'"),
                    (Path('/dev/video4'),'Intel RealSense Depth Camera',"[0]: 'YUYV' (YUYV 4:2:2)")]
        self.assertEqual(self.choose(candidates),Path('/dev/video4'))

    def test_unrelated_webcam_is_not_used(self):
        candidates=[(Path('/dev/video0'),'Laptop webcam',"'YUYV'"),
                    (Path('/dev/video6'),'Intel RealSense Depth Camera',"'YUYV'")]
        self.assertEqual(self.choose(candidates),Path('/dev/video6'))

    def test_no_color_stream_is_reported(self):
        with self.assertRaisesRegex(RuntimeError,'未找到'):
            self.choose([(Path('/dev/video0'),'Intel RealSense Depth Camera',"'Z16 '")])

    def test_multiple_color_cameras_require_explicit_choice(self):
        with self.assertRaisesRegex(RuntimeError,'多个'):
            self.choose([(Path('/dev/video4'),'Intel RealSense Depth Camera',"'YUYV'"),
                         (Path('/dev/video10'),'Intel RealSense Depth Camera',"'YUYV'")])


if __name__=='__main__':unittest.main()
