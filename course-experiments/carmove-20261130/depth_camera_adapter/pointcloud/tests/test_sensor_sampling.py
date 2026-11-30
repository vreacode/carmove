"""只构造标准点云消息，不创建 ROS 节点或发布指令。"""
import importlib.util
from pathlib import Path
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from sensor_msgs_py import point_cloud2
from std_msgs.msg import Header

SOURCE=Path(__file__).resolve().parents[2]/'dashboard_platform/agent/sensor_bridge.py'
spec=importlib.util.spec_from_file_location('sensor_bridge_test',SOURCE)
module=importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class SamplingTests(unittest.TestCase):
    def node(self):
        return SimpleNamespace(max_points=3,send_interval=1/3,last_lidar_recv=0.0,last_lidar_ts=0.0,
            pointcloud_hz=0.0,lidar_translation=(0,0,0),lidar_rotation=(0,0,0,1),
            latest_points=[],latest_point_count=0)

    def test_bounded_sample_covers_whole_input(self):
        node=self.node()
        msg=point_cloud2.create_cloud_xyz32(Header(),[(i,0,0) for i in range(1,11)])
        with patch.object(module.time,'time',return_value=100.0):
            module.SensorBridgeNode.on_pointcloud(node,msg)
        self.assertEqual(node.latest_points[::3],[1.0,5.0,9.0])
        self.assertLessEqual(node.latest_point_count,3)

    def test_decode_rate_is_limited(self):
        node=self.node()
        first=point_cloud2.create_cloud_xyz32(Header(),[(1,0,0)])
        second=point_cloud2.create_cloud_xyz32(Header(),[(9,0,0)])
        with patch.object(module.time,'time',return_value=100.0):module.SensorBridgeNode.on_pointcloud(node,first)
        with patch.object(module.time,'time',return_value=100.05):module.SensorBridgeNode.on_pointcloud(node,second)
        self.assertEqual(node.latest_points,[1.0,0.0,0.0])


if __name__=='__main__':unittest.main()
