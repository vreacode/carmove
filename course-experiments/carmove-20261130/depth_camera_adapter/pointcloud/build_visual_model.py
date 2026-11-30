#!/usr/bin/env python3
"""从已有 URDF 导出零位静态外观，忽略碰撞、质量和关节状态。仅需 NumPy。"""
import argparse
import json
import math
from pathlib import Path
import re
import struct
import xml.etree.ElementTree as ET

import numpy as np

ROS_TO_VIEW = np.array([[0,-1,0],[0,0,1],[-1,0,0]], dtype=float)


def origin(element):
    transform = np.eye(4)
    if element is None:
        return transform
    transform[:3,3] = np.fromstring(element.get('xyz','0 0 0'), sep=' ')
    roll,pitch,yaw = np.fromstring(element.get('rpy','0 0 0'), sep=' ')
    cr,sr,cp,sp,cy,sy = math.cos(roll),math.sin(roll),math.cos(pitch),math.sin(pitch),math.cos(yaw),math.sin(yaw)
    transform[:3,:3] = [[cy*cp,cy*sp*sr-sy*cr,cy*sp*cr+sy*sr],
                         [sy*cp,sy*sp*sr+cy*cr,sy*sp*cr-cy*sr],[-sp,cp*sr,cp*cr]]
    return transform


def read_stl(path):
    data = path.read_bytes()
    count = struct.unpack_from('<I',data,80)[0] if len(data)>=84 else 0
    if 84+count*50==len(data):
        dtype=np.dtype([('normal','<f4',(3,)),('vertices','<f4',(3,3)),('attribute','<u2')])
        return np.frombuffer(data, dtype=dtype, offset=84, count=count)['vertices'].reshape(-1,3).astype(float)
    values=re.findall(rb'\bvertex\s+([-+\deE.]+)\s+([-+\deE.]+)\s+([-+\deE.]+)',data)
    if not values:
        raise ValueError(f'无法读取 STL：{path}')
    return np.array(values,dtype=float)


def primitive(geometry, package):
    mesh=geometry.find('mesh')
    if mesh is not None:
        name=mesh.attrib['filename']
        if name.startswith('package://wheeltec_robot_urdf/'):
            path=package/name.removeprefix('package://wheeltec_robot_urdf/')
        else:
            path=Path(name)
            if not path.is_absolute(): path=package/path
        vertices=read_stl(path)
        return vertices*np.fromstring(mesh.get('scale','1 1 1'),sep=' ')
    box=geometry.find('box')
    if box is not None:
        vertices=np.array([[-1,-1,-1],[1,-1,-1],[1,1,-1],[-1,1,-1],[-1,-1,1],[1,-1,1],[1,1,1],[-1,1,1]],dtype=float)
        faces=np.array([[0,2,1],[0,3,2],[4,5,6],[4,6,7],[0,1,5],[0,5,4],[3,7,6],[3,6,2],[0,4,7],[0,7,3],[1,2,6],[1,6,5]])
        return (vertices*np.fromstring(box.attrib['size'],sep=' ')/2)[faces].reshape(-1,3)
    cylinder=geometry.find('cylinder')
    if cylinder is not None:
        radius=float(cylinder.attrib['radius']); half=float(cylinder.attrib['length'])/2
        triangles=[]
        for i in range(20):
            a,b=i*math.tau/20,(i+1)*math.tau/20
            p,q=[radius*math.cos(a),radius*math.sin(a)],[radius*math.cos(b),radius*math.sin(b)]
            low,high=[*p,-half],[*p,half]; low2,high2=[*q,-half],[*q,half]
            triangles.extend([[low,low2,high2],[low,high2,high],[[0,0,-half],low2,low],[[0,0,half],high,high2]])
        return np.array(triangles,dtype=float).reshape(-1,3)
    raise ValueError('该外观几何尚不支持，未用其他车型或假模型替代。')


def reduce_mesh(vertices, cell):
    # 顶点聚类保持原车型比例；6 毫米网格减少 CAD 细节和传输量。
    keys=np.floor(vertices/cell).astype(np.int64)
    _,inverse=np.unique(keys,axis=0,return_inverse=True)
    counts=np.bincount(inverse)
    points=np.column_stack([np.bincount(inverse,weights=vertices[:,i])/counts for i in range(3)])
    faces=inverse.reshape(-1,3)
    faces=faces[(faces[:,0]!=faces[:,1])&(faces[:,1]!=faces[:,2])&(faces[:,0]!=faces[:,2])]
    if not len(faces): return points,faces,np.zeros_like(points)
    normals=np.zeros_like(points)
    face_normals=np.cross(points[faces[:,1]]-points[faces[:,0]],points[faces[:,2]]-points[faces[:,0]])
    for i in range(3): np.add.at(normals,faces[:,i],face_normals)
    lengths=np.linalg.norm(normals,axis=1)
    normals/=np.maximum(lengths[:,None],1e-12)
    return points,faces,normals


def export_model(urdf, package, output, cell=0.006):
    robot=ET.parse(urdf).getroot()
    parents={j.find('child').attrib['link']:(j.find('parent').attrib['link'],origin(j.find('origin'))) for j in robot.findall('joint')}
    transforms={}
    def link_transform(name):
        if name not in transforms:
            transforms[name]=link_transform(parents[name][0])@parents[name][1] if name in parents else np.eye(4)
        return transforms[name]
    doc={'asset':{'version':'2.0','generator':'Go2-CAPS 静态外观导出'},'scene':0,'scenes':[{'nodes':[]}],
         'nodes':[],'meshes':[],'materials':[],'bufferViews':[],'accessors':[],'buffers':[]}
    binary=bytearray(); raw_triangles=0; final_triangles=0
    def accessor(array, component, kind, target, bounds=False):
        dtype='<f4' if component==5126 else '<u4'
        data=np.asarray(array,dtype=dtype)
        view=len(doc['bufferViews']); offset=len(binary)
        binary.extend(data.tobytes());binary.extend(b'\0'*((-len(binary))%4))
        doc['bufferViews'].append({'buffer':0,'byteOffset':offset,'byteLength':data.nbytes,'target':target})
        entry={'bufferView':view,'componentType':component,'count':len(data),'type':kind}
        if bounds:
            entry['min']=data.min(axis=0).astype(float).tolist();entry['max']=data.max(axis=0).astype(float).tolist()
        doc['accessors'].append(entry)
        return len(doc['accessors'])-1
    for link in robot.findall('link'):
        for visual in link.findall('visual'):
            vertices=primitive(visual.find('geometry'),package)
            matrix=link_transform(link.attrib['name'])@origin(visual.find('origin'))
            vertices=(vertices@matrix[:3,:3].T+matrix[:3,3])@ROS_TO_VIEW.T
            raw_triangles+=len(vertices)//3
            points,faces,normals=reduce_mesh(vertices,cell)
            if not len(faces):continue
            final_triangles+=len(faces)
            position=accessor(points,5126,'VEC3',34962,True)
            normal=accessor(normals,5126,'VEC3',34962)
            indices=accessor(faces.reshape(-1),5125,'SCALAR',34963)
            color=visual.find('material/color')
            rgba=[float(v) for v in color.get('rgba').split()] if color is not None else [.65,.69,.73,1]
            material=len(doc['materials'])
            doc['materials'].append({'pbrMetallicRoughness':{'baseColorFactor':rgba,'metallicFactor':.05,'roughnessFactor':.8},'doubleSided':True})
            mesh=len(doc['meshes'])
            doc['meshes'].append({'name':link.attrib['name'],'primitives':[{'attributes':{'POSITION':position,'NORMAL':normal},'indices':indices,'material':material}]})
            doc['scenes'][0]['nodes'].append(len(doc['nodes']))
            doc['nodes'].append({'name':link.attrib['name'],'mesh':mesh})
    doc['buffers']=[{'byteLength':len(binary)}]
    encoded=json.dumps(doc,separators=(',',':'),ensure_ascii=True).encode()
    encoded+=b' '*((-len(encoded))%4)
    output.parent.mkdir(parents=True,exist_ok=True)
    output.write_bytes(struct.pack('<4sII',b'glTF',2,12+8+len(encoded)+8+len(binary))
                       +struct.pack('<I4s',len(encoded),b'JSON')+encoded
                       +struct.pack('<I4s',len(binary),b'BIN\0')+binary)
    return {'source_urdf':str(urdf),'output':str(output),'visual_parts':len(doc['meshes']),
            'source_triangles':raw_triangles,'output_triangles':final_triangles,'bytes':output.stat().st_size,
            'simplification_grid_m':cell,'laser_link_to_base_link':link_transform('laser_link').tolist() if 'laser_link' in parents else None,
            'scope':'静态外观，不含碰撞体、质量、控制或关节动画'}


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--urdf',type=Path,required=True);parser.add_argument('--package',type=Path,required=True)
    parser.add_argument('--output',type=Path,required=True);parser.add_argument('--cell',type=float,default=.006)
    args=parser.parse_args()
    if args.cell<=0:parser.error('网格大小必须大于零')
    report=export_model(args.urdf,args.package,args.output,args.cell)
    args.output.with_suffix('.metadata.json').write_text(json.dumps(report,ensure_ascii=False,indent=2))
    print(json.dumps(report,ensure_ascii=False))
