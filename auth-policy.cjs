const windowMs=15*60*1000;
const attemptSql=`INSERT INTO auth_attempts(key,window_started_at,attempts,locked_until) VALUES (?,?,1,0)
ON CONFLICT(key) DO UPDATE SET
 attempts=CASE WHEN ?-window_started_at>? THEN 1 ELSE attempts+1 END,
 locked_until=CASE WHEN locked_until>? THEN locked_until WHEN ?-window_started_at>? THEN 0 WHEN attempts+1>=5 THEN ? ELSE 0 END,
 window_started_at=CASE WHEN ?-window_started_at>? THEN ? ELSE window_started_at END`;
const attemptArgs=(key,now)=>[key,now,now,windowMs,now,now,windowMs,now+windowMs,now,windowMs,now];
const securityHeaders={
 'X-Content-Type-Options':'nosniff','Referrer-Policy':'strict-origin-when-cross-origin','X-Frame-Options':'DENY',
 'Content-Security-Policy':"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'"
};
module.exports={attemptSql,attemptArgs,securityHeaders};
