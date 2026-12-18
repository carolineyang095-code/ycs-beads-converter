-- 每天 10h（巴黎冬令时）自动发"明天见"提醒邮件。要在 studio-visites 函数部署好之后执行。
create extension if not exists pg_cron;
create extension if not exists pg_net;
select cron.schedule('studio-visites-rappel', '0 9 * * *', $$
  select net.http_post(
    url := 'https://rfhvvendmvfcfclsxjxb.supabase.co/functions/v1/studio-visites',
    headers := '{"Content-Type":"application/json"}'::jsonb,
    body := '{"action":"rappels"}'::jsonb)
$$);
