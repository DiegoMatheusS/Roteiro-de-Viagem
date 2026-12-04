import test from 'node:test';
import assert from 'node:assert/strict';
import {createRateLimiter} from '../server/rateLimit';

test('rate limiter rejects requests beyond quota and renews expired windows',()=>{
  let time=1000;const limit=createRateLimiter(4,()=>time);
  limit('a',2,1000);limit('a',2,1000);
  assert.throws(()=>limit('a',2,1000),{status:429});
  time+=1000;limit('a',2,1000);
});

test('rate limiter bounds memory without evicting active counters',()=>{
  let time=0;const limit=createRateLimiter(2,()=>time);
  limit('a',1,1000);limit('b',1,3000);
  assert.throws(()=>limit('c',1,1000),{status:429});
  assert.throws(()=>limit('a',1,1000),{status:429});
  time=1500;limit('c',1,1000);
  assert.throws(()=>limit('b',1,3000),{status:429});
});

test('rate-limit keys group an IPv6 subscriber /64 and unwrap IPv4-mapped addresses',async()=>{
  const {rateLimitAddress}=await import('../server/http');
  assert.equal(rateLimitAddress('2001:db8:1:2:aaaa::1'),'2001:db8:1:2::/64');
  assert.equal(rateLimitAddress('2001:DB8:1:2:ffff:ffff:ffff:ffff'),'2001:db8:1:2::/64');
  assert.equal(rateLimitAddress('2001:db8::'),'2001:db8:0:0::/64');
  assert.equal(rateLimitAddress('::1'),'0:0:0:0::/64');
  assert.equal(rateLimitAddress('fe80::1%eth0'),'fe80:0:0:0::/64');
  assert.equal(rateLimitAddress('::ffff:203.0.113.9'),'203.0.113.9');
  assert.equal(rateLimitAddress('64:ff9b::203.0.113.9'),'64:ff9b:0:0::/64');
  assert.equal(rateLimitAddress('203.0.113.9'),'203.0.113.9');
  assert.equal(rateLimitAddress('unknown'),'unknown');
});

test('failure limiter counts only failures and blocks the key until the window ends',async()=>{
  const {createFailureLimiter}=await import('../server/rateLimit');
  let time=0;const limiter=createFailureLimiter(2,1000,10,()=>time);
  limiter.check('a');limiter.fail('a');limiter.check('a');limiter.fail('a');
  assert.throws(()=>limiter.check('a'),{status:429});
  limiter.check('b');
  time=1000;limiter.check('a');
});
