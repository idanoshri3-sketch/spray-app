# הפעלת התראות ערב (פעם אחת, כ-10 דקות)

## 1. יצירת הפונקציה
1. Supabase → הפרויקט → **Edge Functions** → **Deploy a new function** → **Via Editor**.
2. שם הפונקציה: `notify`
3. מוחקים את הקוד שמופיע ומדביקים את כל התוכן של `supabase/functions/notify/index.ts` מהמאגר.
4. **Deploy function**.
5. בדף הפונקציה → **Details** (או Settings) → מכבים את **Enforce JWT verification** (Verify JWT) → שמירה.

## 2. מפתחות
Edge Functions → **Secrets** → Add new secret, פעמיים:
- `VAPID_PUBLIC_KEY` = `BJqkT06Dpk-rGq0nm1Q2W49lsaerRPLJv1YZr5La3IoD8nU7JhdKJ0u-dAB1zrc8jnuDGxC2TgunO3lvTYxoHKg`
- `VAPID_PRIVATE_KEY` = המפתח הפרטי (נשלח בנפרד, לא נשמר במאגר)

## 3. תזמון כל שעה
SQL Editor → מדביקים ומריצים:
```sql
create extension if not exists pg_cron;
create extension if not exists pg_net;
select cron.schedule('notify-hourly', '0 * * * *', $$
  select net.http_post(
    url := 'https://uvslufpyfnhzysgbfqka.supabase.co/functions/v1/notify',
    headers := '{"Content-Type": "application/json"}'::jsonb,
    body := '{}'::jsonb);
$$);
```

## 4. בטלפון
הגדרות וסנכרון → התראות לטלפון → **הפעלה** → **שליחת בדיקה**.
באייפון: רק אחרי התקנה למסך הבית.
