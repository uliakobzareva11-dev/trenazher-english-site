// Only explicitly projected technical IDs and results may cross this boundary.
export async function hashProgressKey(value){
  const bytes = await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value));
  return Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('');
}

export async function callProgress(api,route,{token,body,method=body ? 'POST' : 'GET'}={}){
  const url = new URL(api);
  if(url.username || url.password || url.search || url.hash ||
    (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost','127.0.0.1'].includes(url.hostname))))
    throw new Error('Неверный адрес сервера сохранения.');
  const headers = {};
  if(token && !/^[A-Za-z0-9_-]{43}$/.test(token))throw new Error('Проверьте ключ подключения.');
  if(token) headers.Authorization = 'Bearer '+token;
  if(body) headers['Content-Type'] = 'application/json';
  let response;
  try{response = await fetch(url.href.replace(/\/$/,'')+route,{
    method,headers,body:body ? JSON.stringify(body) : undefined,
    credentials:'omit',cache:'no-store',referrerPolicy:'no-referrer',signal:AbortSignal.timeout(15000)
  });}catch{throw new Error('Нет связи с сервером. Результаты ещё не сохранены на нём. Повтори сохранение позже.');}
  if(!response.ok){
    const messages = {
      401:'Доступ к сохранению отозван. Попроси новый код подключения.',
      403:'Нет доступа к этим результатам.',
      409:'Результаты изменились. Обнови их и повтори действие.',
      413:'Слишком большой объём результатов для передачи.',
      429:'Слишком много запросов. Повтори позже.'
    };
    const error = new Error(messages[response.status] || 'Сервер не принял результаты. Повтори действие позже.');
    error.status = response.status;
    throw error;
  }
  return response.status === 204 ? null : response.json();
}
