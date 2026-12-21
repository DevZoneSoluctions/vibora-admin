import { initializeApp, getApps, cert } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';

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
      projectId,
      clientEmail,
      privateKey: privateKey.replace(/\\n/g, '\n'),
    };
  }

  return null;
}

function getFirebaseAdmin() {
  if (!getApps().length) {
    const serviceAccount = parseServiceAccount();
    if (!serviceAccount) {
      return null;
    }
    initializeApp({
      credential: cert(serviceAccount),
    });
  }
  return {
    auth: getAuth(),
    db: getFirestore(),
  };
}

async function verifyAdminCaller(req, adminAuth, adminDb) {
  const authHeader = req.headers.authorization || '';
  const token = authHeader.startsWith('Bearer ')
    ? authHeader.slice('Bearer '.length).trim()
    : '';

  if (!token) {
    return { ok: false, status: 401, error: 'Missing Authorization Bearer token.' };
  }

  let decoded;
  try {
    decoded = await adminAuth.verifyIdToken(token);
  } catch {
    return { ok: false, status: 401, error: 'Invalid or expired Firebase ID token.' };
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
    adminDb.collection('admins').doc(decoded.uid).get(),
    adminDb.collection('users').doc(decoded.uid).get(),
  ]);

  if (adminDoc.exists || userDoc.data()?.role === 'Admin') {
    return { ok: true, decoded };
  }

  return { ok: false, status: 403, error: 'Forbidden: Admin privileges required.' };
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
  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    return res.end();
  }

  const sendJson = (status, payload) => {
    if (typeof res.status === 'function') {
      return res.status(status).json(payload);
    }
    res.statusCode = status;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify(payload));
  };

  if (req.method !== 'POST') {
    return sendJson(405, { error: 'Method not allowed' });
  }

  let sdk;
  try {
    sdk = getFirebaseAdmin();
  } catch (err) {
    return sendJson(500, { error: err.message, code: 'admin-init-failed' });
  }

  if (!sdk) {
    return sendJson(503, {
      error:
        'Firebase Admin SDK is not configured. Add FIREBASE_SERVICE_ACCOUNT in Environment Variables.',
      code: 'admin-not-configured',
    });
  }

  const { auth: adminAuth, db: adminDb } = sdk;
  const authCheck = await verifyAdminCaller(req, adminAuth, adminDb);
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
  const userRef = adminDb.collection('users').doc(targetDocId);
  const userSnap = await userRef.get();
  const authUid = userSnap.data()?.uid || uidInput;

  // 1. Delete from Firebase Authentication
  try {
    await adminAuth.deleteUser(authUid);
  } catch (err) {
    if (err?.code !== 'auth/user-not-found') {
      return sendJson(500, {
        error: err?.message || 'Failed to delete user from Firebase Authentication.',
        code: err?.code || 'auth-delete-failed',
      });
    }
  }

  // 2. Delete from Cloud Firestore (users doc + related purchase/coin request docs)
  const cleanupTargets = [
    userRef,
    adminDb.collection('userspurchases').doc(targetDocId),
    adminDb.collection('coin_requests').doc(targetDocId),
  ];

  if (authUid && authUid !== targetDocId) {
    cleanupTargets.push(
      adminDb.collection('users').doc(authUid),
      adminDb.collection('userspurchases').doc(authUid),
      adminDb.collection('coin_requests').doc(authUid)
    );
  }

  for (const ref of cleanupTargets) {
    await adminDb.recursiveDelete(ref).catch(() => {});
  }

  return sendJson(200, {
    ok: true,
    uid: authUid,
    docId: targetDocId,
    authDeleted: true,
    firestoreDeleted: true,
  });
}
