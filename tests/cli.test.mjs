// Never run an installer or a lifecycle command against the user's installation.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'

const windows = process.platform === 'win32'
const mac = process.platform === 'darwin'
const name = windows ? 'yopo.exe' : 'yopo'
const binary = process.env.YOPO_EXE || resolve('target/debug', name)
const digest = file => createHash('sha256').update(readFileSync(file)).digest('hex')
const read = path => JSON.parse(readFileSync(path, 'utf8'))

function profile(t) {
  const root = mkdtempSync(join(tmpdir(), 'yopo-cli 测试 & '))
  const home = join(root, 'home')
  const data = join(root, 'private-data')
  const session = join(data, 'session.json')
  const exe = mac ? join(home, 'Applications/Yopo.app/Contents/MacOS/yopo') :
    join(home, '.local/bin', name)
  mkdirSync(dirname(exe), {recursive:true})
  copyFileSync(binary, exe)
  chmodSync(exe, 0o755)
  const env = {...process.env, HOME:home, XDG_DATA_HOME:join(home, 'share'),
    XDG_CONFIG_HOME:join(home, 'config'), CHROME_CONFIG_HOME:join(home, 'chrome'),
    YOPO_DATA_DIR:data, YOPO_PORT:'0', YOPO_TRAY:'0'}
  function cli(command, expected, options={}) {
    const result = spawnSync(options.exe || exe, [command, ...(options.args || [])], {
      cwd:root, env:{...env, ...options.env}, encoding:'utf8', windowsHide:true, timeout:20000,
    })
    assert.ifError(result.error)
    // On Windows an existing HKCU registration may refer to a different
    // installation. Never rewrite it for the disposable test executable.
    if (expected === undefined && windows && command === 'doctor') {
      const doc = JSON.parse(result.stdout)
      const conflict = Object.values(doc.nativeMessaging).some(r=>!['ok','missing'].includes(r.status))
      expected = conflict ? 1 : 0
    }
    assert.equal(result.status, expected ?? 0, command+' '+result.stderr)
    return result.stdout
  }
  t.after(()=>{
    if (existsSync(session)) cli('stop')
    rmSync(root, {recursive:true,force:true,maxRetries:5})
  })
  return {root, home, data, session, env, exe, cli}
}

test('CLI help, version, stopped status and doctor do not initialize the data directory', t=>{
  const {root, cli, data, session, exe} = profile(t)
  const version = cli('--version').trim()
  assert.match(version, /^yopo \d+\.\d+\.\d+/)
  const help = cli('--help')
  for (const cmd of ['start','restart','status','stop','serve','open','doctor','update','uninstall','check','probe','native'])
    assert(help.includes(cmd))
  for (const cmd of ['status','stop']) assert.equal(JSON.parse(cli(cmd,3)).status, 'stopped')
  cli('start',1,{args:['extra']})
  cli('typo',1)
  const doctor = () => {
    const report = cli('doctor')
    assert(!report.includes(root) && !report.includes('private-data'))
    const doc = JSON.parse(report)
    assert.equal(doc.service.status, 'stopped')
    assert.equal('yopo '+doc.cliVersion, version)
    assert.equal(doc.managed, false)
    assert.deepEqual(Object.keys(doc.nativeMessaging).sort(), ['Chrome','Edge','Firefox'])
    return report
  }
  doctor()
  assert(!existsSync(data))
  mkdirSync(data,{mode:0o700})
  writeFileSync(join(data,'daemon.lock'),'')
  writeFileSync(session, JSON.stringify({key:'private-session-token',port:1,executable:exe}))
  try {
    assert(!doctor().includes('private-session-token'))
    assert.equal(JSON.parse(cli('status',3)).status,'stopped')
    assert.deepEqual(readdirSync(data).sort(), ['daemon.lock','session.json'])
  } finally {
    rmSync(session)
  }
})

test('start reuses only the same installation, restart checks ports and stop waits for cleanup', t=>{
  const {root, data, session, cli} = profile(t)
  const first = JSON.parse(cli('start'))
  assert.equal(first.ok,true)
  assert.deepEqual(JSON.parse(cli('start')),first)
  assert.deepEqual(JSON.parse(cli('status')),first)
  const previous = read(session)
  assert.equal(first.url,'http://127.0.0.1:'+previous.port)
  assert((cli('--version')).includes(first.daemonVersion))
  const report = cli('doctor')
  assert.equal(JSON.parse(report).service.status,'running')
  assert(!report.includes(previous.key) && !report.includes('private-data'))
  const other = join(root,name)
  copyFileSync(binary, other)
  for (const command of ['start','restart','stop','status']) cli(command,1,{exe:other})
  assert.equal(JSON.parse(cli('doctor',1,{exe:other})).service.status, 'error')

  const busy = profile(t)
  busy.cli('start')
  for (const port of ['invalid', String(read(busy.session).port)]) {
    cli('restart',1,{env:{YOPO_PORT:port}})
    assert.equal(read(session).key,previous.key)
    assert.deepEqual(JSON.parse(cli('status')),first)
  }
  const restarted = JSON.parse(cli('restart',0,{env:{YOPO_PORT:String(previous.port)}}))
  assert.equal(restarted.url,first.url)
  assert.notEqual(read(session).key,previous.key)
  assert.equal(JSON.parse(cli('stop')).ok,true)
  assert(!existsSync(session) && existsSync(join(data,'stopped')))
  const entries = readdirSync(data)
  cli('status',3)
  cli('stop',3)
  assert.equal(JSON.parse(cli('doctor')).service.status,'stopped')
  assert.deepEqual(readdirSync(data),entries)
  assert.equal(JSON.parse(cli('restart')).ok,true)
})

test('managed actions verify local receipt, ignore CWD scripts, and propagate exit codes', t=>{
  const {root,home,data,exe,env,cli} = profile(t)
  const state = windows ? join(dirname(exe),'.yopo-install') :
    join(mac ? join(home,'Library/Application Support') : env.XDG_DATA_HOME,'app.yopo.installer')
  mkdirSync(state,{recursive:true,mode:0o700})
  const file = windows ? 'install.ps1' : 'install.sh'
  const script = join(state,file)
  const receipt = join(state,windows ? 'receipt.json' : 'receipt')
  const body = windows ?
    'param([string]$Action,[int]$CallerPid)\nif ($CallerPid -le 0) {exit 10}\nWrite-Output $Action\nexit 27\n' :
    'printf "%s\\n" "$1"\nexit 27\n'
  writeFileSync(join(root,file),'exit 42\n')
  writeFileSync(script,body,{mode:0o700})
  cli('update',1)
  cli('uninstall',1)
  if (windows) {
    const manager = join(state,'windows-manage.ps1')
    const registrar = join(state,'register-host.ps1')
    writeFileSync(manager,'# local fixture')
    writeFileSync(registrar,'# local fixture')
    writeFileSync(receipt,JSON.stringify({schema:'yopo-windows-v1',exe,
      installerSha256:digest(script),exeSha256:digest(exe),
      managerSha256:digest(manager),registrarSha256:digest(registrar)}))
  } else {
    const target = mac ? join(home,'Applications/Yopo.app') : exe
    writeFileSync(receipt,['Yopo installer v1',digest(script)+' '+script,digest(exe)+' '+target,''].join('\n'),{mode:0o600})
  }
  for (const action of ['update','uninstall']) {
    assert.equal(cli(action,27).trim(),(windows?'':'--')+action)
    cli(action,1,{args:['--extra']})
  }
  writeFileSync(script,'exit 42\n')
  cli('uninstall',1)
  cli('update',1)
  assert(!existsSync(data))
})

test('Unix doctor reads only the per-browser paths used by the package', {skip:windows}, t=>{
  const {home,exe,env,cli,data} = profile(t)
  const support = join(home,'Library/Application Support')
  const directories = mac
    ? [join(support,'Google/Chrome/NativeMessagingHosts'),join(support,'Microsoft Edge/NativeMessagingHosts'),
      join(support,'Mozilla/NativeMessagingHosts')]
    : [join(env.CHROME_CONFIG_HOME,'google-chrome/NativeMessagingHosts'),
      join(env.XDG_CONFIG_HOME,'microsoft-edge/NativeMessagingHosts'),join(home,'.mozilla/native-messaging-hosts')]
  const ids = ['amgcoppimcnphahjpmimgonlleiflgdk','boekofglnhkncggdoiockcnokmbdfeci','yopo@local.yopo.app']
  for (const [index,dir] of directories.entries()) {
    mkdirSync(dir,{recursive:true})
    const grant = index === 2 ? {allowed_extensions:[ids[index]]}
      : {allowed_origins:['chrome-extension://'+ids[index]+'/']}
    writeFileSync(join(dir,'app.yopo.native.json'),JSON.stringify({name:'app.yopo.native',type:'stdio',path:exe,...grant}))
  }
  const healthy = JSON.parse(cli('doctor'))
  for (const host of Object.values(healthy.nativeMessaging)) assert.equal(host.status,'ok')
  const chrome = join(directories[0],'app.yopo.native.json')
  const custom = 'p'.repeat(32)
  writeFileSync(chrome,JSON.stringify({...read(chrome),allowed_origins:['chrome-extension://'+custom+'/']}))
  const broken = cli('doctor',1)
  assert(!broken.includes(custom))
  assert.equal(JSON.parse(broken).nativeMessaging.Chrome.status,'storeIdMissing')
  assert(!existsSync(data))
})
