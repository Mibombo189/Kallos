// Formula detection for the live math preview bubble.
import { katexMacros, katexSource, mathAt } from '../src/renderer/src/editor/mathRegion'

let failed = 0
function check(name: string, cond: boolean, detail?: unknown): void {
  if (cond) console.log(`  ok   ${name}`)
  else {
    failed++
    console.log(`  FAIL ${name}`, detail ?? '')
  }
}

const at = (s: string): ReturnType<typeof mathAt> => mathAt(s.replace('|', ''), s.indexOf('|'))

export default async function run(): Promise<number> {
  const BS = '\\'
  check('inline $', at('Energy $E=mc|^2$ here')?.body === 'E=mc^2' && at('Energy $E=mc|^2$ here')?.display === false)
  check('not in math after $...$', at('a $x$ and |b') === null)
  check('unclosed inline (typing)', at('Let $x+| ')?.body === 'x+ ')
  check('display $$', at('$$a+|b$$')?.display === true && at('$$a+|b$$')?.body === 'a+b')
  check('\\[ \\]', at('x ' + BS + '[ ' + BS + 'int_0^1 |f ' + BS + ']')?.display === true)
  check('\\( \\)', at(BS + '( a|b ' + BS + ')')?.body === ' ab ')
  const env = at(BS + 'begin{align}\n a &= b|\\\\\n c &= d\n' + BS + 'end{align}')
  check('align environment', env?.env === 'align' && env.display && env.body.includes('c &= d'), env)
  check('escaped dollar is not math', at('costs ' + BS + '$5 |now') === null)
  check('comment ignored', at('% $x\nplain |text') === null)
  check('paragraph break ends $', at('$x\n\ny|') === null)

  check('align -> aligned', katexSource({ start: 0, end: 0, body: 'a &= b \\label{e}', display: true, env: 'align*' }) === '\\begin{aligned}a &= b \\end{aligned}')
  check('braces closed while typing', katexSource({ start: 0, end: 0, body: '\\frac{a}{', display: false, env: null }) === '\\frac{a}{}')
  check('dangling \\left closed', katexSource({ start: 0, end: 0, body: '\\left( x', display: false, env: null }).endsWith('\\right.'))
  const mac = katexMacros('\\newcommand{\\R}{\\mathbb{R}}\n\\DeclareMathOperator{\\tr}{tr}')
  check('macros', mac['\\R'] === '\\mathbb{R}' && mac['\\tr'] === '\\operatorname{tr}', mac)
  return failed
}
