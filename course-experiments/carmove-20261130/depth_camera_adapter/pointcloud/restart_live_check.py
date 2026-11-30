"""Explicit real-service restart acceptance; never run implicitly as a unit test."""
import argparse
import asyncio
import json
import os
from pathlib import Path
import time
from urllib.error import URLError, HTTPError
from urllib.request import Request, urlopen

from dashboard_platform.server.config import ServerSettings
from restart_console import verify_live_cloud, matching_processes


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--execute', action='store_true')
    args = parser.parse_args()
    if not args.execute:
        raise SystemExit('requires --execute: this restarts real console services')
    settings = ServerSettings()
    def request(path, body=None, authenticated=True):
        headers = {'Authorization':'Bearer '+settings.auth_token} if authenticated else {}
        if body is not None:
            headers['Content-Type'] = 'application/json'
        req = Request('http://127.0.0.1:8081'+path,
                      data=json.dumps(body).encode() if body is not None else None, headers=headers)
        with urlopen(req, timeout=12) as response:
            return response.status, json.load(response)
    status = request('/api/system/status')[1]
    model = status.get('model_status') or {}
    summary = request('/api/alerts/summary')[1]
    before_pids = {role: matching_processes(role) for role in ('server','agent','camera')}
    report = {'before': {'pids':before_pids, 'alerts':summary, 'model_running':model.get('running'), 'model_id':model.get('model_id')}}
    try:
        request('/api/system/restart', {}, authenticated=False)
        raise AssertionError('anonymous restart unexpectedly accepted')
    except HTTPError as exc:
        assert exc.code == 401
    code, job = request('/api/system/restart', {})
    assert code == 202
    duplicate = request('/api/system/restart', {})[1]
    assert duplicate['id'] == job['id']
    report['duplicate_reused_job'] = True
    started = time.monotonic()
    deadline = started + 160
    while time.monotonic() < deadline:
        try:
            state = request('/api/system/restart-status')[1]
            if state.get('id') == job['id'] and state.get('state') in {'succeeded','failed'}:
                break
        except (URLError, TimeoutError, ConnectionError):
            pass
        time.sleep(1)
    else:
        raise RuntimeError('restart acceptance timed out')
    report['job'] = state
    report['elapsed_seconds'] = round(time.monotonic()-started, 2)
    report['after'] = {'pids': {role:matching_processes(role) for role in before_pids},
                       'alerts':request('/api/alerts/summary')[1]}
    assert state['state'] == 'succeeded', state['message']
    assert report['before']['alerts'] == report['after']['alerts'], 'restart changed alert counts'
    for role in before_pids:
        assert len(report['after']['pids'][role]) == 1
        assert report['after']['pids'][role] != before_pids[role]
    report['live_check'] = asyncio.run(verify_live_cloud())
    # Acceptance temporarily stops detection. Restore the user's prior inference settings.
    if model.get('running'):
        command = model.get('command') or []
        payload = {'model_id':model['model_id'], 'source':model.get('source'),
                   'view':bool(model.get('view_enabled')), 'annotate':'--annotate' in command,
                   'half':'--half' in command}
        options = {'--vid-stride':('vid_stride',int), '--img-size':('img_size',int),
                   '--conf':('conf',float), '--iou':('iou',float), '--device':('device',str),
                   '--event-classes':('event_classes',str)}
        for flag, (key, convert) in options.items():
            if flag in command:
                payload[key] = convert(command[command.index(flag)+1])
        request('/api/model/start', payload)
        report['restored_previous_model'] = model['model_id']
    report['checked_at'] = time.strftime('%Y-%m-%d %H:%M:%S %z')
    output = Path('runtime/console_restart_acceptance.json')
    output.write_text(json.dumps(report,ensure_ascii=False,indent=2), encoding='utf-8')
    os.chmod(output,0o600)
    print(json.dumps(report,ensure_ascii=False))


if __name__ == '__main__':
    main()
