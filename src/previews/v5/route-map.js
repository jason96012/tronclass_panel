export const routeMap = {
  overview:{ file:'index.html', id:'overview', label:'總覽', icon:'home', load:()=>import('./overview.js') },
  materials:{ file:'materials.html', id:'materials', label:'教材雲端', icon:'folder', style:'page-styles/materials.css', load:()=>import('./materials.js') },
  radar:{ file:'radar.html', id:'radar', label:'點名監控', icon:'pulse', load:()=>import('./radar.js') },
  accounts:{ file:'accounts.html', id:'accounts-page', label:'帳號管理', icon:'users', permission:'review:accounts', load:()=>import('./accounts.js') },
  lab:{ file:'lab.html', id:'design-lab', label:'Design Lab', icon:'gear', load:()=>import('./lab.js') },
  document:{ file:'document.html', id:'document-page', label:'教材預覽', parent:'materials', load:()=>import('./document.js') }
};

const base = new URL('.',import.meta.url);
export const routeURL = key => new URL(routeMap[key].file,base);

export function resolveRoute(value) {
  const url = new URL(value,location.href);
  if (url.origin !== base.origin) return null;
  for (const [key,route] of Object.entries(routeMap)) {
    if (url.pathname === routeURL(key).pathname || (key==='overview' && url.pathname===base.pathname)) {
      return {key,route,url};
    }
  }
  return null;
}

function item(id) {
  const {label,icon,permission}=routeMap[id];
  return {id,label,icon,permission,href:routeURL(id).href};
}

export const navigationGroups = [
  {label:'工作區',items:[item('overview'),item('radar'),{id:'calendar',label:'課表',icon:'calendar'},item('materials')]},
  {label:'管理',items:[item('accounts'),{id:'maintenance',label:'系統維護',icon:'gear'}]}
];
