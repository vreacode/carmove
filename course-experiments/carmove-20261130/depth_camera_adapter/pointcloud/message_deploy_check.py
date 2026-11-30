"""Deploy verification only; does not ingest synthetic events or mark real messages read."""
import asyncio
import json
import os
from pathlib import Path
import subprocess
import time
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen
from dashboard_platform.server.config import ServerSettings
from restart_console import verify_live_cloud, matching_processes, preflight

ROOT=Path.cwd()
settings=ServerSettings()
def request(path,body=None,authenticated=True):
    headers={'Authorization':'Bearer '+settings.auth_token} if authenticated else {}
    if body is not None: headers['Content-Type']='application/json'
    req=Request('http://127.0.0.1:8081'+path,headers=headers,data=json.dumps(body).encode() if body is not None else None)
    with urlopen(req,timeout=15) as response:return response.status,json.load(response)

def original_listeners():
    lines=subprocess.check_output(['ss','-ltnp'],text=True).splitlines()
    return sorted(line for line in lines if any(':'+str(port)+' ' in line for port in (8080,9001)))

def main():
    preflight()
    model=request('/api/model/status')[1]
    if 'model_status' in model:model=model['model_status']
    # Persist settings locally on the car for recovery; never print URLs or command arguments.
    recovery=ROOT/'runtime/message_deploy_model_recovery.json'
    recovery.write_text(json.dumps(model),encoding='utf-8');os.chmod(recovery,0o600)
    original=original_listeners()
    before_pids={role:matching_processes(role) for role in ('server','agent','camera')}
    payload=None
    if model.get('running'):
        command=model.get('command') or []
        payload={'model_id':model['model_id'],'source':model.get('source'),'view':bool(model.get('view_enabled')),
                 'annotate':'--annotate' in command,'half':'--half' in command}
        for flag,key,convert in [('--vid-stride','vid_stride',int),('--img-size','img_size',int),('--conf','conf',float),
                                 ('--iou','iou',float),('--device','device',str),('--event-classes','event_classes',str)]:
            if flag in command:payload[key]=convert(command[command.index(flag)+1])
        request('/api/model/stop',{})
    report={'before_pids':before_pids,'before_alerts':request('/api/alerts/summary')[1],
            'original_listeners_before':original,'model_was_running':bool(model.get('running'))}
    try:
        started=time.monotonic()
        code,job=request('/api/system/restart',{})
        assert code==202
        while time.monotonic()-started<150:
            try:
                state=request('/api/system/restart-status')[1]
                if state.get('id')==job['id'] and state.get('state') in ('succeeded','failed'):break
            except (URLError,TimeoutError,ConnectionError):pass
            time.sleep(1)
        else:raise RuntimeError('restart timed out')
        assert state['state']=='succeeded',state.get('message')
        report['restart_seconds']=round(time.monotonic()-started,2)
        report['after_pids']={role:matching_processes(role) for role in before_pids}
        report['after_alerts']=request('/api/alerts/summary')[1]
        assert report['before_alerts']==report['after_alerts'],'unexpected alert count change'
        messages=request('/api/alerts/messages')[1]
        assert messages['total']==report['after_alerts']['pending']+report['after_alerts']['registered']
        report['messages']={key:messages[key] for key in ('total','unread')}
        assert all(item['message_state'] in ('auto','manual','pending') for item in messages['items'])
        for path,body in [('/api/alerts/messages',None),('/api/alerts/messages/read',{'ids':[]})]:
            try:request(path,body,False)
            except HTTPError as exc:assert exc.code==401
            else:raise AssertionError('anonymous messages API accepted')
        report['anonymous_rejected']=True
        # Empty list proves the read endpoint is wired without clearing any user's unread messages.
        read=request('/api/alerts/messages/read',{'ids':[]})[1]
        assert read['unread']==messages['unread'] and read['total']==messages['total']
        report['read_empty_preserved_unread']=True
        report['live_check']=asyncio.run(verify_live_cloud())
        report['original_listeners_after']=original_listeners()
        assert original==report['original_listeners_after'],'original console listener changed'
        for role in before_pids:
            assert len(report['after_pids'][role])==1
            assert before_pids[role]!=report['after_pids'][role]
        report['verified']=True
    finally:
        if payload is not None:
            request('/api/model/start',payload)
            restored=request('/api/model/status')[1]
            report['model_restored']=bool(restored.get('running'))
            report['model_id']=restored.get('model_id')
        report['checked_at']=time.strftime('%Y-%m-%d %H:%M:%S %z')
        output=ROOT/'runtime/message_deploy_acceptance.json'
        output.write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding='utf-8')
        os.chmod(output,0o600)
        print(json.dumps(report,ensure_ascii=False))

if __name__=='__main__':main()
