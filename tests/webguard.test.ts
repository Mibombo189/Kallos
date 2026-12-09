// The AI's web lookups: only public http(s) addresses may load.
import { allowedUrl, isPrivateIp } from '../src/main/webTools'

let failed = 0
function check(name: string, cond: boolean, detail?: unknown): void {
  if (cond) console.log(`  ok   ${name}`)
  else {
    failed++
    console.log(`  FAIL ${name}`, detail ?? '')
  }
}

export default async function run(): Promise<number> {
  for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '::1', 'fd00::1', 'fe80::1', '::ffff:127.0.0.1'])
    check(`private ${ip}`, isPrivateIp(ip))
  for (const ip of ['8.8.8.8', '172.32.0.1', '151.101.1.69', '2606:4700::1111']) check(`public ${ip}`, !isPrivateIp(ip))
  check('localhost refused', !(await allowedUrl('http://localhost:3000/')))
  check('loopback IP refused', !(await allowedUrl('http://127.0.0.1:9931/v1')))
  check('IPv6 loopback refused', !(await allowedUrl('http://[::1]/')))
  check('file: refused', !(await allowedUrl('file:///C:/Windows/win.ini')))
  check('garbage refused', !(await allowedUrl('not a url')))
  check('public IP literal allowed', await allowedUrl('https://8.8.8.8/'))
  return failed
}
