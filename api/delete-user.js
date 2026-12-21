import { createSign, createVerify } from 'node:crypto';

const SECURE_TOKEN_CERTS_URL =
  'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';
const OAUTH_TOKEN_URL = 'https://oauth2.googleapis.com/token';

let cachedCerts = null;
let certsExpiresAt = 0;

function base64UrlEncode(input) {
  return Buffer.from(input)
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

function base64UrlDecode(str) {
  const pad = str.length % 4 === 0 ? '' : '='.repeat(4 - (str.length % 4));
  const b64 = (str + pad).replace(/-/g, '+').replace(/_/g, '/');
  return Buffer.from(b64, 'base64');
}

function parseServiceAccount() {
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT;
  if (raw) {
    try {
      const trimmed = raw.trim();
      const jsonStr = trimmed.startsWith('{')
        ? trimmed
        : Buffer.from(trimmed, 'base64').toString('utf8');
      const parsed = JSON.parse(jsonStr);
      if (parsed.private_key) {
        parsed.private_key = parsed.private_key.replace(/\\n/g, '\n');
      }
      return parsed;
    } catch (err) {
      throw new Error(`Invalid FIREBASE_SERVICE_ACCOUNT JSON: ${err.message}`, {
        cause: err,
      });
    }
  }

  const projectId = process.env.FIREBASE_PROJECT_ID;
  const clientEmail = process.env.FIREBASE_CLIENT_EMAIL;
  const privateKey = process.env.FIREBASE_PRIVATE_KEY;

  if (projectId && clientEmail && privateKey) {
    return {
      project_id: projectId,
      client_email: clientEmail,
      private_key: privateKey.replace(/\\n/g, '\n'),
    };
  }

  return null;
}

async function getGoogleAccessToken(sa) {
  const now = Math.floor(Date.now() / 1000);
  const header = base64UrlEncode(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claim = base64UrlEncode(
    JSON.stringify({
      iss: sa.client_email,
      scope: [
        'https://www.googleapis.com/auth/cloud-platform',
        'https://www.googleapis.com/auth/identitytoolkit',
        'https://www.googleapis.com/auth/firebase',
      ].join(' '),
      aud: OAUTH_TOKEN_URL,
      iat: now,
      exp: now + 3600,
    })
  );

  const unsigned = `${header}.${claim}`;
  const signer = createSign('RSA-SHA256');
  signer.update(unsigned);
  signer.end();
  const signature = base64UrlEncode(signer.sign(sa.private_key));
  const assertion = `${unsigned}.${signature}`;

  const res = await fetch(OAUTH_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion,
    }).toString(),
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.access_token) {
    throw new Error(
      data.error_description || data.error || 'Failed to obtain Google OAuth2 access token.'
    );
  }
  return data.access_token;
}

async function getSecureTokenCerts() {
  if (cachedCerts && Date.now() < certsExpiresAt) {
    return cachedCerts;
  }
  const res = await fetch(SECURE_TOKEN_CERTS_URL);
  if (!res.ok) {
    throw new Error('Failed to fetch Firebase public certificates.');
  }
  const certs = await res.json();
  const cacheControl = res.headers.get('cache-control') || '';
  const maxAgeMatch = cacheControl.match(/max-age=(\d+)/);
  const maxAgeSec = maxAgeMatch ? parseInt(maxAgeMatch[1], 10) : 300;
  cachedCerts = certs;
  certsExpiresAt = Date.now() + maxAgeSec * 1000;
  return certs;
}

async function verifyFirebaseIdToken(idToken, projectId) {
  const parts = idToken.split('.');
  if (parts.length !== 3) {
    throw new Error('Malformed Firebase ID token.');
  }

  const [headerB64, payloadB64, sigB64] = parts;
  const header = JSON.parse(base64UrlDecode(headerB64).toString('utf8'));
  const payload = JSON.parse(base64UrlDecode(payloadB64).toString('utf8'));

  if (header.alg !== 'RS256' || !header.kid) {
    throw new Error('Invalid Firebase ID token header.');
  }

  const certs = await getSecureTokenCerts();
  const certPem = certs[header.kid];
  if (!certPem) {
    throw new Error('Unknown Firebase ID token signing key.');
  }

  const verifier = createVerify('RSA-SHA256');
  verifier.update(`${headerB64}.${payloadB64}`);
  verifier.end();
  const validSig = verifier.verify(certPem, base64UrlDecode(sigB64));
  if (!validSig) {
    throw new Error('Invalid Firebase ID token signature.');
  }

  const now = Math.floor(Date.now() / 1000);
  if (payload.aud !== projectId) {
    throw new Error('Firebase ID token audience mismatch.');
  }
  if (payload.iss !== `https://securetoken.google.com/${projectId}`) {
    throw new Error('Firebase ID token issuer mismatch.');
  }
  if (!payload.sub || typeof payload.sub !== 'string') {
    throw new Error('Firebase ID token missing subject.');
  }
  if (!payload.exp || payload.exp <= now) {
    throw new Error('Firebase ID token has expired.');
  }

  return {
    uid: payload.sub,
    email: payload.email || '',
    admin: payload.admin === true,
  };
}

async function firestoreGetDoc(projectId, accessToken, docPath) {
  const url = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents/${docPath}`;
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (res.status === 404) return null;
  if (!res.ok) return null;
  return res.json();
}

async function firestoreDeleteDoc(projectId, accessToken, docPath) {
  const url = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents/${docPath}`;
  await fetch(url, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${accessToken}` },
  }).catch(() => {});
}

async function firestoreDeleteSubcollection(projectId, accessToken, parentPath, subcol) {
  const listUrl = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents/${parentPath}/${subcol}?pageSize=200`;
  const res = await fetch(listUrl, {
    headers: { Authorization: `Bearer ${accessToken}` },
  }).catch(() => null);
  if (!res || !res.ok) return;
  const data = await res.json().catch(() => ({}));
  const docs = data.documents || [];
  await Promise.all(
    docs.map((d) => {
      const marker = '/documents/';
      const idx = d.name?.indexOf(marker) ?? -1;
      if (idx === -1) return Promise.resolve();
      const relPath = d.name.slice(idx + marker.length);
      return firestoreDeleteDoc(projectId, accessToken, relPath);
    })
  );
}

async function verifyAdminCaller(req, projectId, accessToken) {
  const authHeader = req.headers.authorization || '';
  const token = authHeader.startsWith('Bearer ')
    ? authHeader.slice('Bearer '.length).trim()
    : '';

  if (!token) {
    return { ok: false, status: 401, error: 'Missing Authorization Bearer token.' };
  }

  let decoded;
  try {
    decoded = await verifyFirebaseIdToken(token, projectId);
  } catch (err) {
    return {
      ok: false,
      status: 401,
      error: err?.message || 'Invalid or expired Firebase ID token.',
    };
  }

  const authorizedEmails = (
    process.env.ADMIN_EMAILS ||
    process.env.ADMIN_EMAIL ||
    process.env.VITE_ADMIN_EMAIL ||
    'admin@vibora.com'
  )
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);

  const callerEmail = (decoded.email || '').trim().toLowerCase();
  if ((callerEmail && authorizedEmails.includes(callerEmail)) || decoded.admin === true) {
    return { ok: true, decoded };
  }

  const [adminDoc, userDoc] = await Promise.all([
    firestoreGetDoc(projectId, accessToken, `admins/${decoded.uid}`),
    firestoreGetDoc(projectId, accessToken, `users/${decoded.uid}`),
  ]);

  const userRole = userDoc?.fields?.role?.stringValue || '';
  if (adminDoc || userRole === 'Admin') {
    return { ok: true, decoded };
  }

  return { ok: false, status: 403, error: 'Forbidden: Admin privileges required.' };
}

async function deleteFirebaseAuthUser(projectId, accessToken, uid) {
  const url = `https://identitytoolkit.googleapis.com/v1/projects/${projectId}/accounts:delete`;
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ localId: uid }),
  });

  if (res.ok) return true;

  const errData = await res.json().catch(() => ({}));
  const msg = errData?.error?.message || '';
  if (msg === 'USER_NOT_FOUND') {
    return true;
  }

  throw new Error(msg || `Auth delete failed (${res.status})`);
}

async function readJsonBody(req) {
  if (req.body !== undefined) {
    return typeof req.body === 'string' ? JSON.parse(req.body || '{}') : req.body || {};
  }
  const chunks = [];
  for await (const chunk of req) {
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  return raw ? JSON.parse(raw) : {};
}

export default async function handler(req, res) {
  const sendJson = (status, payload) => {
    if (typeof res.status === 'function') {
      return res.status(status).json(payload);
    }
    res.statusCode = status;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify(payload));
  };

  try {
    if (req.method === 'OPTIONS') {
      res.statusCode = 204;
      return res.end();
    }

    if (req.method !== 'POST') {
      return sendJson(405, { error: 'Method not allowed' });
    }

    const sa = parseServiceAccount();
    if (!sa || !sa.project_id || !sa.client_email || !sa.private_key) {
      return sendJson(503, {
        error:
          'Firebase Admin credentials are not configured. Add FIREBASE_SERVICE_ACCOUNT in Vercel Environment Variables.',
        code: 'admin-not-configured',
      });
    }

    const projectId = sa.project_id;
    const accessToken = await getGoogleAccessToken(sa);

    const authCheck = await verifyAdminCaller(req, projectId, accessToken);
    if (!authCheck.ok) {
      return sendJson(authCheck.status, { error: authCheck.error });
    }

    const body = await readJsonBody(req);
    const docId = typeof body.docId === 'string' ? body.docId.trim() : '';
    const uidInput = typeof body.uid === 'string' ? body.uid.trim() : docId;

    if (!uidInput) {
      return sendJson(400, { error: 'User UID is required.' });
    }

    if (uidInput === authCheck.decoded.uid) {
      return sendJson(400, { error: 'Cannot delete the active admin account.' });
    }

    const targetDocId = docId || uidInput;
    const userDoc = await firestoreGetDoc(projectId, accessToken, `users/${targetDocId}`);
    const authUid = userDoc?.fields?.uid?.stringValue || uidInput;

    // 1. Delete from Firebase Authentication
    await deleteFirebaseAuthUser(projectId, accessToken, authUid);

    // 2. Delete from Cloud Firestore (users + related purchase/coin docs & subcollections)
    const idsToClean = Array.from(new Set([targetDocId, authUid].filter(Boolean)));
    for (const id of idsToClean) {
      await Promise.all([
        firestoreDeleteSubcollection(projectId, accessToken, `userspurchases/${id}`, 'messages'),
        firestoreDeleteSubcollection(projectId, accessToken, `userspurchases/${id}`, 'requests'),
        firestoreDeleteSubcollection(projectId, accessToken, `users/${id}`, 'gifts'),
        firestoreDeleteSubcollection(projectId, accessToken, `users/${id}`, 'blocked'),
      ]);
      await Promise.all([
        firestoreDeleteDoc(projectId, accessToken, `users/${id}`),
        firestoreDeleteDoc(projectId, accessToken, `userspurchases/${id}`),
        firestoreDeleteDoc(projectId, accessToken, `coin_requests/${id}`),
      ]);
    }

    return sendJson(200, {
      ok: true,
      uid: authUid,
      docId: targetDocId,
      authDeleted: true,
      firestoreDeleted: true,
    });
  } catch (err) {
    return sendJson(500, {
      error: err?.message || 'Unexpected server error while deleting user.',
      code: 'delete-user-failed',
    });
  }
}
