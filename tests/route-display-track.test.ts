import test from 'node:test';
import assert from 'node:assert/strict';
import {locateOnRoute,pointAlongRoute,routeHeadingAt,routeLength} from '../src/services/routeDisplayTrack';
import {routeProgressRenderKey} from '../src/services/routeProgress';
import type {CameraPoint} from '../src/services/mapCameraController';

const road:CameraPoint[]=[[-23.55,-46.63],[-23.5496,-46.63],[-23.5496,-46.6285]];
const near=(a:number,b:number,tolerance=0.5)=>assert.ok(Math.abs(a-b)<tolerance,`${a} ~= ${b}`);

test('distances along the road and points at a distance follow the polyline, not a straight line',()=>{
  const north=0.0004*111195;near(routeLength(road),north+0.0015*111195*Math.cos(-23.5496*Math.PI/180),1);
  const corner=pointAlongRoute(road,north);near(corner[0],-23.5496,1e-7);near(corner[1],-46.63,1e-7);
  const past=pointAlongRoute(road,north+10);near(past[0],-23.5496,1e-7);
  assert.deepEqual(pointAlongRoute(road,-5),road[0]);assert.deepEqual(pointAlongRoute(road,1e6),road[2]);
});
test('a fix is located along the road inside the corridor and rejected outside it',()=>{
  const located=locateOnRoute(road,[-23.5498,-46.63004],0,0,15)!;
  near(located.along,0.0002*111195);near(located.offsetMeters,4.1,0.3);
  assert.equal(locateOnRoute(road,[-23.5498,-46.6305],0,0,15),null,'a parallel street 20 m away is not the route');
  assert.equal(locateOnRoute([road[0]],road[0]),null);
});
test('road direction sweeps through a corner and is exact on straight streets',()=>{
  const north=0.0004*111195;
  near(routeHeadingAt(road,10)!,0,1e-6);near(routeHeadingAt(road,north+20)!,90,1e-6);
  near(routeHeadingAt(road,north)!,45,0.5);
  const sweep=[-6,-3,0,3,6].map(offset=>routeHeadingAt(road,north+offset)!);
  for(let i=1;i<sweep.length;i++)assert.ok(sweep[i]>sweep[i-1]);
  near(sweep[0],0,1e-6);near(sweep.at(-1)!,90,1e-6);
});

test('guidance redraws the grey travelled line every 2 m under the arrow, not every 20 m',()=>{
  const keys=(step?:number)=>new Set([0,3,6,9,12,15].map(meters=>
    routeProgressRenderKey(road,[-23.55+meters/111195,-46.63],0,0,step))).size;
  assert.equal(keys(),1,'default 20 m buckets');
  assert.equal(keys(2),6);
});
