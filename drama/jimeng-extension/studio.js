// The NAS build changes the manifest's studio host, never the user's selection.
const studioHost=new URL(chrome.runtime.getManifest().host_permissions.find(host=>host.startsWith('http://'))).hostname
const local='http://'+studioHost+':4317'
const isNas=studioHost!=='127.0.0.1'
async function studioHeaders(){
  const headers={'X-Drama':'local'}
  if(isNas){
    const {panelKey}=await chrome.storage.session.get('panelKey')
    if(!panelKey) throw Error('请点「打开片场」登录 NAS，侧栏会自动刷新。')
    headers['X-Studio']=panelKey
  }
  return headers
}
function exclusiveStudio(work){
  return navigator.locks.request('doerme-studio',{ifAvailable:true},lock=>{
    if(!lock) throw Error('另一窗口正在处理即梦任务，请稍后重试。')
    return work()
  })
}
