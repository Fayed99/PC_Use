const {test}=require('node:test'),a=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm')
const {parseHTML}=require('linkedom')

function loadPopup({tabs=[],onMessage}){
 const html=fs.readFileSync('extension/popup.html','utf8')
 const {window}=parseHTML(html)
 const {document}=window
 const sent=[],logs=[]
 const chrome={
  tabs:{async query(q){return tabs}},
  runtime:{async sendMessage(msg){sent.push(msg);return onMessage(msg)}}
 }
 const blockedStorage={
  getItem(){throw Error('storage forbidden')},
  setItem(){throw Error('storage forbidden')},
  removeItem(){throw Error('storage forbidden')}
 }
 const fakeConsole={
  log:(...args)=>logs.push(args.join(' ')),
  info:(...args)=>logs.push(args.join(' ')),
  warn:(...args)=>logs.push(args.join(' ')),
  error:(...args)=>logs.push(args.join(' '))
 }
 const ctx=vm.createContext({
  document,window,chrome,URL,Date,Intl,Number,String,Boolean,Object,Array,
  localStorage:blockedStorage,sessionStorage:blockedStorage,console:fakeConsole
 })
 vm.runInContext(fs.readFileSync('extension/popup.js','utf8'),ctx)
 const tick=()=>new Promise(r=>setImmediate(r))
 return {window,document,sent,logs,tick}
}

test('popup displays active HTTP(S) origin only, required disclosures, shares with one-time code, and stops',async()=>{
 const expiresAt=Date.now()+600000
 let sharedState={shared:false}
 const {window,document,sent,logs,tick}=loadPopup({
  tabs:[{id:42,url:'https://mail.example.com/inbox?secret=1#top',title:'Private Inbox',favIconUrl:'https://mail.example.com/fav.ico'}],
  onMessage(msg){
   if(msg.type==='status')return sharedState
   if(msg.type==='share'){
    sharedState={shared:true,origin:msg.origin,expiresAt,client:'Work <AI>'}
    return sharedState
   }
   if(msg.type==='stop'){
    sharedState={shared:false}
    return sharedState
   }
   return {shared:false}
  }
 })
 await tick()

 // Initial status query
 a.equal(sent.length,1)
 a.equal(sent[0].type,'status')

 // Displays origin only (never full URL path/query/hash or title)
 const originText=document.querySelector('#tab-origin').textContent
 a.equal(originText,'https://mail.example.com')
 a.equal(document.body.textContent.includes('secret=1'),false)
 a.equal(document.body.textContent.includes('Private Inbox'),false)

 // Required disclosure points are present
 const noticeText=document.querySelector('#disclosure').textContent
 a.match(noticeText,/logged-in/i)
 a.match(noticeText,/one connection/i)
 a.match(noticeText,/enabled permissions/i)
 a.match(noticeText,/navigat/i)
 a.match(noticeText,/file/i)
 a.match(noticeText,/expir/i)

 // Share sends only {type:'share',code,tabId,origin} and clears code input without logging/storing
 const codeInput=document.querySelector('#code')
 codeInput.value='  ONE-TIME-CODE-99  '
 document.querySelector('#share-form').dispatchEvent(new window.Event('submit',{bubbles:true,cancelable:true}))
 await tick()

 a.equal(sent.length,2)
 a.deepEqual({...sent[1]},{type:'share',code:'ONE-TIME-CODE-99',tabId:42,origin:'https://mail.example.com'})
 a.equal(codeInput.value,'')
 a.equal(logs.join('\n').includes('ONE-TIME-CODE-99'),false)

 // Shared state shown safely escaped, Stop enabled, Share disabled (one active shared tab per profile)
 const statusText=document.querySelector('#status-detail').textContent
 a.match(statusText,/https:\/\/mail\.example\.com/)
 a.match(statusText,/Work <AI>/)
 a.equal(document.querySelector('#status-detail ai'),null)
 a.equal(document.querySelector('#stop-btn').disabled,false)
 a.equal(document.querySelector('#share-btn').disabled,true)

 // Stop sends {type:'stop'} and resets to idle
 document.querySelector('#stop-btn').click()
 await tick()
 a.equal(sent.length,3)
 a.deepEqual({...sent[2]},{type:'stop'})
 a.equal(document.querySelector('#stop-btn').disabled,true)
 a.equal(document.querySelector('#share-btn').disabled,false)
})

test('popup blocks non-HTTP(S) tabs and surfaces worker errors safely',async()=>{
 for(const url of ['chrome://extensions','about:blank','file:///etc/passwd']){
  const {document,tick}=loadPopup({
   tabs:[{id:7,url}],
   onMessage:()=>({shared:false})
  })
  await tick()
  a.equal(document.querySelector('#share-btn').disabled,true,`expected Share disabled for ${url}`)
  a.match(document.querySelector('#tab-origin').textContent,/HTTP|HTTPS|unsupported/i)
 }

 const {window,document,sent,tick}=loadPopup({
  tabs:[{id:9,url:'http://127.0.0.1:3000/app'}],
  onMessage(msg){
   if(msg.type==='status')return {shared:false}
   if(msg.type==='share')return {shared:false,error:'Invalid <b>code</b> or expired.'}
   return {shared:false}
  }
 })
 await tick()

 // Empty code rejected locally without calling sendMessage
 document.querySelector('#code').value='   '
 document.querySelector('#share-form').dispatchEvent(new window.Event('submit',{bubbles:true,cancelable:true}))
 await tick()
 a.equal(sent.length,1)
 a.match(document.querySelector('#error').textContent,/code/i)

 // Worker error displayed escaped and code cleared
 document.querySelector('#code').value='BAD-CODE'
 document.querySelector('#share-form').dispatchEvent(new window.Event('submit',{bubbles:true,cancelable:true}))
 await tick()
 a.equal(document.querySelector('#code').value,'')
 a.equal(document.querySelector('#error').textContent,'Invalid <b>code</b> or expired.')
 a.equal(document.querySelector('#error b'),null)
})
