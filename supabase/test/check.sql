\set ON_ERROR_STOP 0
\set A '00000000-0000-0000-0000-00000000000a'
\set B '00000000-0000-0000-0000-00000000000b'
create temp table results (name text, ok boolean);
grant all on results to authenticated, anon;
create or replace function pg_temp.expect(name text, ok boolean) returns void language sql as $$ insert into results values (name, ok) $$;

-- as A
set role authenticated; select set_config('request.jwt.claim.sub', :'A', false);
insert into public.states (user_id, version, blob) values (:'A', 1, 'v1.AAAAAAAAAAAAAAAA.' || repeat('B', 40));
select pg_temp.expect('A can insert own row', (select count(*) = 1 from public.states));
update public.states set version = 2, blob = 'v1.AAAAAAAAAAAAAAAA.' || repeat('C', 40) where user_id = :'A' and version = 1;
select pg_temp.expect('A updates with the right version', (select version = 2 from public.states where user_id = :'A'));
with u as (update public.states set version = 3 where user_id = :'A' and version = 1 returning 1) select pg_temp.expect('a stale version updates nothing', (select count(*) = 0 from u));
\echo -- expect an error next (duplicate)
insert into public.states (user_id, version, blob) values (:'A', 1, 'v1.AAAAAAAAAAAAAAAA.' || repeat('D', 40));
\echo -- expect an error next (A cannot write B's row)
insert into public.states (user_id, version, blob) values (:'B', 1, 'v1.AAAAAAAAAAAAAAAA.' || repeat('E', 40));
select pg_temp.expect('after the duplicate and cross-user inserts A still has one row of the right version', (select count(*) = 1 and bool_and(version = 2) from public.states));
\echo -- expect errors next (bad blobs)
insert into public.states (user_id, version, blob) values (:'A', 1, 'plain text budget data');
update public.states set blob = 'not encrypted' where user_id = :'A';
update public.states set blob = 'v1.AAAAAAAAAAAAAAAA.' || repeat('Z', 8388608) where user_id = :'A';
update public.states set version = 0 where user_id = :'A';
select pg_temp.expect('bad blobs and version 0 changed nothing', (select version = 2 and blob like 'v1.AAAAAAAAAAAAAAAA.CCC%' from public.states where user_id = :'A'));
\echo -- expect an error next (move row to B)
update public.states set user_id = :'B' where user_id = :'A';
delete from public.states where user_id = :'A';
select pg_temp.expect('A cannot delete the row directly', (select count(*) = 1 from public.states));

-- as B
select set_config('request.jwt.claim.sub', :'B', false);
select pg_temp.expect('B sees nothing of A', (select count(*) = 0 from public.states));
update public.states set blob = 'v1.AAAAAAAAAAAAAAAA.' || repeat('H', 40) where user_id = :'A';
delete from public.states where user_id = :'A';

-- signed out (anon) and no claim at all
reset role; set role anon; select set_config('request.jwt.claim.sub', '', false);
\echo -- expect errors next (anon has no access)
select count(*) from public.states;
insert into public.states (user_id, version, blob) values (:'A', 9, 'v1.AAAAAAAAAAAAAAAA.' || repeat('F', 40));
\echo -- expect an error next (anon cannot run delete_my_account)
select public.delete_my_account();
reset role; select pg_temp.expect('A row survived all of that, unchanged', (select count(*) = 1 and bool_and(version = 2 and blob like 'v1.AAAAAAAAAAAAAAAA.CCC%' and user_id = :'A') from public.states));
select pg_temp.expect('both users still exist', (select count(*) = 2 from auth.users));

-- authenticated but with an empty claim
set role authenticated; select set_config('request.jwt.claim.sub', '', false);
select pg_temp.expect('a signed-in role with no user id sees nothing', (select count(*) = 0 from public.states));
\echo -- expect an error next (no user id)
select public.delete_my_account();

-- B deletes their account: only B goes
select set_config('request.jwt.claim.sub', :'B', false);
select public.delete_my_account();
reset role;
select pg_temp.expect('B deleted, A and A''s copy remain', (select count(*) = 1 from auth.users) and (select count(*) = 1 from public.states));
set role authenticated; select set_config('request.jwt.claim.sub', :'A', false);
select public.delete_my_account();
reset role;
select pg_temp.expect('A deleted: login and saved copy both gone', (select count(*) = 0 from auth.users) and (select count(*) = 0 from public.states));

select (case when ok then 'ok    ' else 'FAIL  ' end) || name as result from results order by ok, name;
select 'passed ' || count(*) filter (where ok) || ', failed ' || count(*) filter (where not ok) from results;
