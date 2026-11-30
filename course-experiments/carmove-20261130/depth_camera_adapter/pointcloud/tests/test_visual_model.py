"""检查仅导出外观以及静态装配位置，不涉及车辆控制。"""
import importlib.util
import json
from pathlib import Path
import struct
import tempfile
import unittest


class VisualExportTests(unittest.TestCase):
    def load_exporter(self):
        source = Path(__file__).resolve().parents[1] / 'build_visual_model.py'
        self.assertTrue(source.exists(), '车辆外观导出工具尚未实现')
        spec = importlib.util.spec_from_file_location('visual_export', source)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        return module

    def export(self, xml):
        module = self.load_exporter()
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            urdf = root/'robot.urdf'
            urdf.write_text(xml)
            output = root/'robot.glb'
            module.export_model(urdf, root, output)
            data = output.read_bytes()
        magic, version, size = struct.unpack_from('<4sII', data)
        self.assertEqual((magic, version, size), (b'glTF',2,len(data)))
        length, chunk_type = struct.unpack_from('<I4s',data,12)
        self.assertEqual(chunk_type,b'JSON')
        return json.loads(data[20:20+length])

    def test_collision_and_inertial_data_are_excluded(self):
        doc = self.export('''<robot name="sample"><link name="base_link">
          <visual><geometry><box size="1 2 3"/></geometry></visual>
          <collision><geometry><box size="100 100 100"/></geometry></collision>
          <inertial><mass value="999"/></inertial></link></robot>''')
        self.assertEqual(len(doc['meshes']),1)
        position=doc['accessors'][0]
        self.assertEqual(position['min'],[-1.0,-1.5,-0.5])
        self.assertEqual(position['max'],[1.0,1.5,0.5])

    def test_fixed_joint_transform_is_preserved(self):
        doc = self.export('''<robot name="sample"><link name="base_link"/>
          <link name="body"><visual><geometry><box size="1 1 1"/></geometry></visual></link>
          <joint name="body_joint" type="fixed"><parent link="base_link"/><child link="body"/>
          <origin xyz="1 0 0" rpy="0 0 0"/></joint></robot>''')
        self.assertEqual(doc['accessors'][0]['min'],[-0.5,-0.5,-1.5])
        self.assertEqual(doc['accessors'][0]['max'],[0.5,0.5,-0.5])


if __name__=='__main__':
    unittest.main()
