import json, tempfile, pathlib, os, subprocess, time, urllib.request, threading, socket, sys, shutil
root=pathlib.Path(__file__).resolve().parents[1]
flags=sys.argv[1:]; workers=int(os.environ.get('BENCH_WORKERS','4'))
with tempfile.TemporaryDirectory(prefix='celex-bench-',dir=str(root.parent)) as tmp:
 s=socket.socket();s.bind(('127.0.0.1',0));port=s.getsockname()[1];s.close();base=f'http://127.0.0.1:{port}';p=pathlib.Path(tmp);payload=p/'sample.bin';size=int(os.environ.get('BENCH_MIB','64'))*1024**2
 with open(payload,'wb') as f:f.truncate(size)
 env={**os.environ,'DATA_DIR':str(p/'data'),'ADMIN_PASSWORD':'benchmark-password-only','HOST':'127.0.0.1','PORT':str(port),'APP_ORIGIN':base,'PUBLIC_LINKS_ENABLED':'0','MAX_CONCURRENT_UPLOADS':str(workers)}
 child=subprocess.Popen(['node',*flags,'server.mjs'],cwd=root,env=env,stdout=subprocess.DEVNULL,stderr=subprocess.PIPE)
 try:
  for i in range(150):
   try:
    if urllib.request.urlopen(base+'/health',timeout=.25).status==200:break
   except OSError:time.sleep(.03)
  else:raise RuntimeError('server did not start')
  def rss():
   for line in pathlib.Path(f'/proc/{child.pid}/status').read_text().splitlines():
    if line.startswith('VmRSS:'):return int(line.split()[1])/1024
   return 0
  time.sleep(.25); idle=rss()
  r=urllib.request.urlopen(urllib.request.Request(base+'/api/login',data=json.dumps({'password':'benchmark-password-only'}).encode(),headers={'Origin':base,'Content-Type':'application/json'}));csrf=json.load(r)['csrf'];cookie=r.headers['Set-Cookie'].split(';')[0]
  time.sleep(.1); peak=rss();start=time.monotonic()
  args=['curl','-sS','--fail-with-body','-o','/dev/null','-w','%{http_code}', '--limit-rate',os.environ.get('BENCH_RATE','32m'),'-H',f'Origin: {base}','-H',f'Cookie: {cookie}','-H',f'X-CSRF-Token: {csrf}','-H','Content-Type: application/octet-stream','-H','Expect:','--data-binary',f'@{payload}',base+'/api/upload']
  procs=[subprocess.Popen([*args,'-H',f'X-File-Name: bench{i}.bin'],stdout=subprocess.PIPE,stderr=subprocess.PIPE) for i in range(workers)]
  while any(x.poll() is None for x in procs):peak=max(peak,rss());time.sleep(.02)
  elapsed=time.monotonic()-start;statuses=[x.communicate()[0].decode() for x in procs];assert all(x=='201' for x in statuses),statuses
  time.sleep(.2);end=rss();print(json.dumps({'flags':flags,'parallel':workers,'bytes_total':size*workers,'idle_rss_MiB':round(idle,1),'peak_rss_MiB':round(peak,1),'after_rss_MiB':round(end,1),'seconds':round(elapsed,2),'statuses':statuses}))
 finally:
  child.terminate();child.wait(timeout=5)
