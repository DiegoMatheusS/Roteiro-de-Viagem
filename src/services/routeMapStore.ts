/** Map data saved along a route, kept in IndexedDB so navigation keeps its map
 * without internet. A resource can belong to several saved routes; shared
 * style files (style, sprites, fonts) are kept for all of them. */
export const SHARED_ROUTE='shared';
export interface StoredMapResource {
  key:string;data:ArrayBuffer;contentType:string;bytes:number;savedAt:number;routes:string[];
}
export interface SavedRouteMap {
  id:string;tripId:string;totalTiles:number;nextIndex:number;savedTiles:number;
  bytes:number;coveredKm:number;routeKm:number;createdAt:number;updatedAt:number;
}
export interface RouteMapStore {
  getResource(key:string):Promise<StoredMapResource|null>;
  /** Stores data, or only links an existing resource to `routeId`. */
  putResource(key:string,routeId:string,data?:ArrayBuffer,contentType?:string):Promise<boolean>;
  getRoute(id:string):Promise<SavedRouteMap|null>;
  putRoute(route:SavedRouteMap):Promise<void>;
  listRoutes():Promise<SavedRouteMap[]>;
  deleteRoute(id:string):Promise<void>;
}

const DB_NAME='ruavo-route-maps-v1',RESOURCES='resources',ROUTES='routes';
function done(tx:IDBTransaction):Promise<void>{
  return new Promise((resolve,reject)=>{
    tx.oncomplete=()=>resolve();
    tx.onerror=()=>reject(tx.error||Error('Falha ao salvar o mapa da rota.'));
    tx.onabort=()=>reject(tx.error||Error('Gravação do mapa da rota cancelada.'));
  });
}
function value<T>(request:IDBRequest<T>):Promise<T>{
  return new Promise((resolve,reject)=>{
    request.onsuccess=()=>resolve(request.result);
    request.onerror=()=>reject(request.error||Error('Falha ao ler o mapa da rota.'));
  });
}
let dbPromise:Promise<IDBDatabase>|null=null;
function openDb():Promise<IDBDatabase>{
  if(typeof indexedDB==='undefined')return Promise.reject(Error('Este aparelho não permite guardar mapas.'));
  if(dbPromise)return dbPromise;
  dbPromise=new Promise<IDBDatabase>((resolve,reject)=>{
    const request=indexedDB.open(DB_NAME,1);
    request.onupgradeneeded=()=>{
      const db=request.result;
      if(!db.objectStoreNames.contains(RESOURCES))
        db.createObjectStore(RESOURCES,{keyPath:'key'}).createIndex('routes','routes',{multiEntry:true});
      if(!db.objectStoreNames.contains(ROUTES))db.createObjectStore(ROUTES,{keyPath:'id'});
    };
    request.onsuccess=()=>{
      const db=request.result;
      db.onversionchange=()=>{db.close();dbPromise=null;};
      db.onclose=()=>{dbPromise=null;};
      resolve(db);
    };
    request.onerror=()=>reject(request.error||Error('Falha ao abrir os mapas salvos.'));
    request.onblocked=()=>reject(Error('Mapas salvos bloqueados por outra janela do app.'));
  }).catch(error=>{dbPromise=null;throw error;});
  return dbPromise;
}

export const indexedDbRouteMapStore:RouteMapStore={
  async getResource(key){
    const db=await openDb();
    return (await value(db.transaction(RESOURCES).objectStore(RESOURCES).get(key)) as StoredMapResource|undefined)??null;
  },
  async putResource(key,routeId,data,contentType='application/octet-stream'){
    const db=await openDb();
    const tx=db.transaction(RESOURCES,'readwrite'),store=tx.objectStore(RESOURCES),end=done(tx);
    const current=await value(store.get(key)) as StoredMapResource|undefined;
    let stored=false;
    if(current){
      if(data){current.data=data;current.bytes=data.byteLength;current.contentType=contentType;current.savedAt=Date.now();}
      if(!current.routes.includes(routeId))current.routes.push(routeId);
      store.put(current);stored=true;
    }else if(data){
      store.put({key,data,contentType,bytes:data.byteLength,savedAt:Date.now(),routes:[routeId]});stored=true;
    }
    await end;return stored;
  },
  async getRoute(id){
    const db=await openDb();
    return (await value(db.transaction(ROUTES).objectStore(ROUTES).get(id)) as SavedRouteMap|undefined)??null;
  },
  async putRoute(route){
    const db=await openDb();
    const tx=db.transaction(ROUTES,'readwrite'),end=done(tx);
    tx.objectStore(ROUTES).put(route);await end;
  },
  async listRoutes(){
    const db=await openDb();
    return await value(db.transaction(ROUTES).objectStore(ROUTES).getAll()) as SavedRouteMap[];
  },
  async deleteRoute(id){
    const db=await openDb();
    const tx=db.transaction([RESOURCES,ROUTES],'readwrite'),end=done(tx);
    tx.objectStore(ROUTES).delete(id);
    const cursorRequest=tx.objectStore(RESOURCES).index('routes').openCursor(IDBKeyRange.only(id));
    cursorRequest.onsuccess=()=>{
      const cursor=cursorRequest.result;
      if(!cursor)return;
      const resource=cursor.value as StoredMapResource;
      resource.routes=resource.routes.filter(route=>route!==id);
      if(resource.routes.length)cursor.update(resource);else cursor.delete();
      cursor.continue();
    };
    await end;
  }
};

/** Same contract in memory, for tests and for devices without IndexedDB. */
export function memoryRouteMapStore():RouteMapStore&{resources:Map<string,StoredMapResource>}{
  const resources=new Map<string,StoredMapResource>(),routes=new Map<string,SavedRouteMap>();
  return {resources,
    async getResource(key){return resources.get(key)??null;},
    async putResource(key,routeId,data,contentType='application/octet-stream'){
      const current=resources.get(key);
      if(current){
        if(data)Object.assign(current,{data,bytes:data.byteLength,contentType,savedAt:Date.now()});
        if(!current.routes.includes(routeId))current.routes.push(routeId);
        return true;
      }
      if(!data)return false;
      resources.set(key,{key,data,contentType,bytes:data.byteLength,savedAt:Date.now(),routes:[routeId]});
      return true;
    },
    async getRoute(id){return routes.get(id)??null;},
    async putRoute(route){routes.set(route.id,{...route});},
    async listRoutes(){return [...routes.values()];},
    async deleteRoute(id){
      routes.delete(id);
      for(const [key,resource] of resources){
        resource.routes=resource.routes.filter(route=>route!==id);
        if(!resource.routes.length)resources.delete(key);
      }
    }
  };
}
