// Mints a Power BI embed token after API Gateway has checked Cognito.
// Deployed copy of dliv-web/scripts/pumpsEmbedToken.mjs.
// GET /pumps/embed uses the Dropbox API Cognito authorizer.
// Secrets stay in this function's environment.

const REQUIRED = [
  "PBI_TENANT_ID",
  "PBI_CLIENT_ID",
  "PBI_CLIENT_SECRET",
  "PBI_WORKSPACE_ID",
  "PBI_REPORT_ID",
];

const ALLOWED_ORIGINS = new Set([
  "https://dliv.com",
  "https://dev.dliv.com",
  "http://localhost:8877",
  "http://127.0.0.1:8877",
]);

export function missingEmbedEnv(env) {
  return REQUIRED.filter((key) => !String(env?.[key] ?? "").trim());
}

export async function mintEmbedToken({ env, fetchImpl, claims }) {
  if (!claims?.sub) {
    return { status: 401, body: { error: "Sign in required." } };
  }
  const missing = missingEmbedEnv(env);
  if (missing.length) {
    return { status: 503, body: { error: "The report is not connected." } };
  }
  const tenant = env.PBI_TENANT_ID.trim();
  const tokenRes = await fetchImpl(
    `https://login.microsoftonline.com/${encodeURIComponent(tenant)}/oauth2/v2.0/token`,
    {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: env.PBI_CLIENT_ID.trim(),
        client_secret: env.PBI_CLIENT_SECRET,
        scope: "https://analysis.windows.net/powerbi/api/.default",
        grant_type: "client_credentials",
      }),
    },
  );
  if (!tokenRes.ok) {
    return { status: 502, body: { error: "Power BI did not accept the service principal." } };
  }
  const tokenBody = await tokenRes.json();
  const aad = tokenBody.access_token;
  if (!aad) return { status: 502, body: { error: "Power BI did not return an access token." } };

  const workspace = env.PBI_WORKSPACE_ID.trim();
  const reportId = env.PBI_REPORT_ID.trim();
  const reportUrl = `https://api.powerbi.com/v1.0/myorg/groups/${workspace}/reports/${reportId}`;
  const headers = { Authorization: `Bearer ${aad}`, "Content-Type": "application/json" };
  const reportRes = await fetchImpl(reportUrl, { headers });
  if (!reportRes.ok) {
    return { status: 502, body: { error: "The Power BI report could not be read." } };
  }
  const report = await reportRes.json();
  const embedRes = await fetchImpl(`${reportUrl}/GenerateToken`, {
    method: "POST",
    headers,
    body: JSON.stringify({ accessLevel: "View" }),
  });
  if (!embedRes.ok) {
    return { status: 502, body: { error: "Power BI did not issue an embed token." } };
  }
  const embed = await embedRes.json();
  if (!report.embedUrl || !embed.token) {
    return { status: 502, body: { error: "Power BI returned an incomplete embed token." } };
  }
  return {
    status: 200,
    body: {
      reportId,
      embedUrl: report.embedUrl,
      accessToken: embed.token,
      expiration: embed.expiration ?? "",
    },
  };
}

export function corsHeaders(origin) {
  const allow = ALLOWED_ORIGINS.has(origin) ? origin : "https://dliv.com";
  return {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": allow,
    "Access-Control-Allow-Headers": "Authorization,Content-Type",
    Vary: "Origin",
  };
}

export async function handler(event, fetchImpl = fetch) {
  // Lambda passes its context object as the second argument. Tests pass fetch.
  const call = typeof fetchImpl === "function" ? fetchImpl : fetch;
  if (event?.httpMethod === "OPTIONS") {
    return {
      statusCode: 204,
      headers: corsHeaders(event.headers?.origin || event.headers?.Origin || ""),
      body: "",
    };
  }
  const claims = event?.requestContext?.authorizer?.claims;
  const result = await mintEmbedToken({ env: process.env, fetchImpl: call, claims });
  return {
    statusCode: result.status,
    headers: corsHeaders(event?.headers?.origin || event?.headers?.Origin || ""),
    body: JSON.stringify(result.body),
  };
}
