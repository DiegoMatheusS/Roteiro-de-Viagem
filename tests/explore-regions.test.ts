import test from 'node:test';
import assert from 'node:assert/strict';
import {EXPLORE_REGIONS,type ExploreRegion} from '../src/catalogs/exploreRegions';
import {EXPLORE_CATALOG} from '../src/catalogs/explore';
import {EXPLORE_AREA_LABELS,exploreArea,explorePlaceToMapPlace,exploreRegionFitPoints,filterExplorePlaces} from '../src/services/explorePlaces';
import {mapAreaBounds,mergePinnedPlaces} from '../src/services/mapAreaFit';
import type {ExplorePlace} from '../src/types/explore';

const place=(city:string,address:string,coords:[number,number]=[-23.5,-46.6]):ExplorePlace=>
  ({id:`${city}:${address}`,name:city,coords,kind:'park',category:'Natureza',city,address});

test('the region picker lists every region from the data file, after "Todas as regiões"',()=>{
  assert.deepEqual(Object.values(EXPLORE_AREA_LABELS),
    ['Todas as regiões','Capital e Grande SP','Interior de SP','Litoral de SP']);
  for(const region of EXPLORE_REGIONS){
    const {south,west,north,east}=region.bounds;
    assert.ok(south<north&&west<east,region.id);
  }
});

test('every catalog place in a region lies inside that region bounds',()=>{
  for(const region of EXPLORE_REGIONS){
    const inside=EXPLORE_CATALOG.filter(item=>exploreArea(item)===region.id);
    assert.ok(inside.length>0,region.id);
    for(const item of inside){
      const [lat,lng]=item.coords,{south,west,north,east}=region.bounds;
      assert.ok(lat>=south&&lat<=north&&lng>=west&&lng<=east,`${item.name} fora de ${region.label}`);
    }
  }
});

test('a new city is one data entry: Belo Horizonte joins without code changes',()=>{
  const regions:ExploreRegion[]=[...EXPLORE_REGIONS,{id:'bh',label:'Belo Horizonte e região',state:'MG',
    cities:['Belo Horizonte','Contagem','Nova Lima'],bounds:{south:-20.2,west:-44.2,north:-19.7,east:-43.8}}];
  assert.equal(exploreArea(place('Belo Horizonte','Praça da Liberdade, Belo Horizonte, MG'),regions),'bh');
  assert.equal(exploreArea(place('Nova Lima','Rua, Nova Lima, MG, Brasil'),regions),'bh');
  // Without the entry MG stays only in "Todas as regiões".
  assert.equal(exploreArea(place('Belo Horizonte','Praça da Liberdade, Belo Horizonte, MG')),undefined);
  // A listed city name in another state does not match.
  assert.equal(exploreArea(place('Santos','Rua, Santos, RJ')),undefined);
  assert.equal(exploreArea(place('Bauru','Rua, Bauru, SP')),'inland');
  assert.equal(exploreArea(place('Ubatuba','Rua, Ubatuba, SP')),'coast');
});

test('choosing a region frames its listed places, or its area when it has none',()=>{
  const coast=filterExplorePlaces(EXPLORE_CATALOG,'all','',undefined,'coast');
  const points=exploreRegionFitPoints(coast,'coast');
  assert.equal(points.length,coast.length);
  const bounds=mapAreaBounds(points)!;
  assert.ok(bounds.south<-23.9&&bounds.east>-45.2,'Santos to Ubatuba');
  assert.ok(bounds.north<-23.3,'does not reach the capital');
  assert.deepEqual(exploreRegionFitPoints([],'inland'),[[-25.31,-53.11],[-19.78,-44.16]]);
  assert.deepEqual(exploreRegionFitPoints([],'all'),[]);
  const all=exploreRegionFitPoints(filterExplorePlaces(EXPLORE_CATALOG,'all','',undefined,'all'),'all');
  assert.equal(all.length,EXPLORE_CATALOG.filter(item=>item.kind!=='police').length);
});

test('map bounds ignore invalid points and widen a single point',()=>{
  assert.equal(mapAreaBounds([]),null);
  assert.equal(mapAreaBounds([[Number.NaN,1]]),null);
  const one=mapAreaBounds([[-23.5,-46.6],[200,0]])!;
  assert.ok(one.north-one.south>=0.0099&&one.east-one.west>=0.0099);
  assert.ok(one.south<-23.5&&one.north>-23.5);
});

test('listed passeios are pinned on the map without duplicating loaded pins',()=>{
  const ubatuba=EXPLORE_CATALOG.find(item=>item.city==='Ubatuba')!;
  const pinned=explorePlaceToMapPlace(ubatuba);
  assert.equal(pinned.lat,ubatuba.coords[0]);assert.equal(pinned.lng,ubatuba.coords[1]);
  assert.equal(pinned.active,true);
  const loaded={...pinned,name:'Carregado pelo mapa'};
  assert.deepEqual(mergePinnedPlaces([loaded],[pinned]).map(item=>item.name),['Carregado pelo mapa']);
  assert.equal(mergePinnedPlaces([],[pinned]).length,1);
});
