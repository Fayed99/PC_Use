const {test}=require('node:test'),a=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm')
const {parseHTML}=require('linkedom')
const {parseWorkflow}=require('../src/automation/workflow-schema.cjs')

test('canvas preserves enforced sandbox policy and blocks review when permissions are missing',()=>{
 const {window}=parseHTML('<html><body></body></html>')
 const {document}=window
 const workspace='a1111111-1111-4111-8111-111111111111'
 const rules={read:'ask',schedule:'ask',create:'ask',execute_command:'off'}
 const client={name:'Example',id:'example',sandbox:{mode:'development'},rules:{[workspace]:rules}}
 const state={folders:[{id:workspace,name:'Notes'}],clients:[client],paused:false}
 vm.runInNewContext(fs.readFileSync('ui/automation.js','utf8'),{window,document,TextEncoder,CustomEvent:window.CustomEvent,URL})
 const render=()=>{document.body.innerHTML=window.pcAutomation.render(state)}
 const review=()=>document.querySelector('[data-flow-act=reviewWorkflow]')
 render()
 document.querySelector('[data-add-op=execute_command]').click()
 a.equal(review().disabled,true)
 a.equal(document.querySelector('[data-flow-field="step.sandbox"]'),null)
 a.match(document.querySelector('.flow-inspector').textContent,/Network access is enabled/)
 rules.execute_command='ask'
 render()
 let plan
 document.addEventListener('pc-workflow-review',e=>{plan=parseWorkflow(e.detail.plan)})
 review().click()
 a.equal(plan.steps.at(-1).op,'execute_command')
 a.equal(Object.hasOwn(plan.steps.at(-1),'sandbox'),false)
 client.sandbox={mode:'native'}
 render()
 review().click()
 a.equal(plan.steps.at(-1).sandbox,true)
})
