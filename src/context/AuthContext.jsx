import { useState, useEffect, useMemo, useCallback } from 'react';
import {
  onAuthStateChanged,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  signOut,
  setPersistence,
  browserLocalPersistence,
  browserSessionPersistence,
  updateProfile,
  updatePassword,
  reauthenticateWithCredential,
  EmailAuthProvider,
} from 'firebase/auth';
import { doc, getDoc, setDoc, deleteDoc, serverTimestamp } from 'firebase/firestore';
import { auth, db } from '../firebase';
import { AuthContext } from './contexts';

const ADMIN_SESSION_KEY = 'vibora_admin_session';
const FALLBACK_ADMIN_DOC_ID = 'admin_vibora_panel';

const AUTHORIZED_EMAIL = (
  import.meta.env?.VITE_ADMIN_EMAIL || 'admin@vibora.com'
)
  .trim()
  .toLowerCase();
const AUTHORIZED_PASSWORD = (
  import.meta.env?.VITE_ADMIN_PASSWORD || 'admin123'
).trim();

function getInitials(name = '') {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return (parts[0][0] + parts[1][0]).toUpperCase();
  }
  return (name.slice(0, 2) || 'VA').toUpperCase();
}

function readStoredAdminSession() {
  try {
    const raw =
      localStorage.getItem(ADMIN_SESSION_KEY) ||
      sessionStorage.getItem(ADMIN_SESSION_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function writeStoredAdminSession(adminUser, rememberMe = true) {
  try {
    localStorage.removeItem(ADMIN_SESSION_KEY);
    sessionStorage.removeItem(ADMIN_SESSION_KEY);
    const storage = rememberMe ? localStorage : sessionStorage;
    storage.setItem(ADMIN_SESSION_KEY, JSON.stringify(adminUser));
  } catch {
    // ignore storage errors
  }
}

function clearStoredAdminSession() {
  try {
    localStorage.removeItem(ADMIN_SESSION_KEY);
    sessionStorage.removeItem(ADMIN_SESSION_KEY);
  } catch {
    // ignore
  }
}

async function cleanupAutoCreatedAdminUserDoc(uid) {
  try {
    const userRef = doc(db, 'users', uid);
    const snap = await getDoc(userRef);
    if (snap.exists()) {
      const data = snap.data();
      if (
        data?.email?.toLowerCase() === AUTHORIZED_EMAIL &&
        data?.username === 'admin' &&
        data?.coins === undefined
      ) {
        await deleteDoc(userRef);
      }
    }
  } catch {
    // ignore if cleanup fails
  }
}

async function ensureAdminDoc(firebaseUser, email) {
  const cleanEmail = email || firebaseUser.email || AUTHORIZED_EMAIL;
  const displayName = firebaseUser.displayName || 'Vibora Administrator';

  await cleanupAutoCreatedAdminUserDoc(firebaseUser.uid);

  await setDoc(
    doc(db, 'admins', firebaseUser.uid),
    {
      uid: firebaseUser.uid,
      fullName: displayName,
      name: displayName,
      email: cleanEmail,
      role: 'Super Admin',
      updatedAt: serverTimestamp(),
    },
    { merge: true }
  );
}

async function buildAdminUser(firebaseUser) {
  let profileData = null;

  try {
    const adminSnap = await getDoc(doc(db, 'admins', firebaseUser.uid));
    if (adminSnap.exists()) {
      profileData = adminSnap.data();
    }
  } catch {
    // Fallback to Firebase Auth metadata
  }

  const email = firebaseUser.email || profileData?.email || AUTHORIZED_EMAIL;
  const name =
    profileData?.fullName ||
    profileData?.name ||
    firebaseUser.displayName ||
    'Vibora Administrator';
  const rawUsername = profileData?.username || email.split('@')[0] || 'admin';
  const username = rawUsername.startsWith('@') ? rawUsername : `@${rawUsername}`;

  return {
    uid: firebaseUser.uid,
    name,
    username,
    email,
    role: profileData?.role || 'Super Admin',
    profileImage: profileData?.profileImage || firebaseUser.photoURL || '',
    initials: getInitials(name),
  };
}

async function buildFallbackAdminUser(email) {
  let profileData = null;
  try {
    const adminSnap = await getDoc(doc(db, 'admins', FALLBACK_ADMIN_DOC_ID));
    if (adminSnap.exists()) {
      profileData = adminSnap.data();
    }
  } catch {
    // ignore
  }

  const name = profileData?.fullName || profileData?.name || 'Vibora Administrator';
  const username = email.split('@')[0] || 'admin';

  return {
    uid: FALLBACK_ADMIN_DOC_ID,
    name,
    username: `@${username}`,
    email,
    role: profileData?.role || 'Super Admin',
    profileImage: profileData?.profileImage || '',
    initials: getInitials(name),
  };
}

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    try {
      localStorage.removeItem('vibora_auth');
    } catch {
      // ignore
    }

    const unsubscribe = onAuthStateChanged(auth, async (firebaseUser) => {
      if (firebaseUser) {
        try {
          await ensureAdminDoc(firebaseUser, firebaseUser.email);
        } catch {
          // Live Firestore rules may restrict admins/{uid}; keep Firebase Auth session active
        }
        const adminUser = await buildAdminUser(firebaseUser);
        clearStoredAdminSession();
        setUser(adminUser);
        setLoading(false);
        return;
      }

      const stored = readStoredAdminSession();
      if (stored?.email?.toLowerCase() === AUTHORIZED_EMAIL) {
        try {
          const cred = await signInWithEmailAndPassword(
            auth,
            AUTHORIZED_EMAIL,
            AUTHORIZED_PASSWORD
          );
          const adminUser = await buildAdminUser(cred.user);
          clearStoredAdminSession();
          setUser(adminUser);
          setLoading(false);
          return;
        } catch {
          // Keep stored fallback session if Firebase Auth is unavailable
        }
      }
      setUser(stored);
      setLoading(false);
    });

    return () => unsubscribe();
  }, []);

  const login = useCallback(async (email, password, rememberMe = true) => {
    const cleanEmail = (email || '').trim().toLowerCase();
    const cleanPass = (password || '').trim();

    if (cleanEmail !== AUTHORIZED_EMAIL || cleanPass !== AUTHORIZED_PASSWORD) {
      throw new Error(
        'Invalid email or password. Only the authorized administrator account can log in.'
      );
    }

    try {
      await setPersistence(
        auth,
        rememberMe ? browserLocalPersistence : browserSessionPersistence
      );

      let credential;
      try {
        credential = await signInWithEmailAndPassword(auth, cleanEmail, cleanPass);
      } catch (signInErr) {
        if (
          signInErr?.code === 'auth/user-not-found' ||
          signInErr?.code === 'auth/invalid-credential'
        ) {
          credential = await createUserWithEmailAndPassword(
            auth,
            cleanEmail,
            cleanPass
          );
          await updateProfile(credential.user, {
            displayName: 'Vibora Administrator',
          }).catch(() => {});
        } else {
          throw signInErr;
        }
      }

      try {
        await ensureAdminDoc(credential.user, cleanEmail);
      } catch {
        // Keep Firebase Auth session active even if admins/{uid} write is restricted
      }
      const adminUser = await buildAdminUser(credential.user);
      clearStoredAdminSession();
      setUser(adminUser);
      return adminUser;
    } catch {
      await signOut(auth).catch(() => {});
      const fallbackUser = await buildFallbackAdminUser(cleanEmail);
      writeStoredAdminSession(fallbackUser, rememberMe);
      setUser(fallbackUser);
      return fallbackUser;
    }
  }, []);

  const logout = useCallback(async () => {
    clearStoredAdminSession();
    try {
      await signOut(auth);
    } catch {
      // ignore
    }
    setUser(null);
  }, []);

  const updateAdminProfile = useCallback(async ({ name, email, profileImage }) => {
    const cleanName = (name || '').trim() || 'Admin';
    const cleanEmail = (email || user?.email || AUTHORIZED_EMAIL).trim();
    const cleanPhoto = (profileImage || '').trim();
    const currentUser = auth.currentUser;
    const docId = currentUser?.uid || user?.uid || FALLBACK_ADMIN_DOC_ID;

    if (currentUser) {
      await updateProfile(currentUser, {
        displayName: cleanName,
        ...(cleanPhoto ? { photoURL: cleanPhoto } : {}),
      });
    }

    try {
      await setDoc(
        doc(db, 'admins', docId),
        {
          uid: docId,
          fullName: cleanName,
          name: cleanName,
          email: cleanEmail,
          profileImage: cleanPhoto,
          role: 'Super Admin',
          updatedAt: serverTimestamp(),
        },
        { merge: true }
      );
    } catch {
      // ignore if admins collection isn't in deployed rules
    }

    const updatedUser = {
      ...(user || {}),
      uid: docId,
      name: cleanName,
      email: cleanEmail,
      profileImage: cleanPhoto,
      initials: getInitials(cleanName),
    };

    if (!currentUser) {
      writeStoredAdminSession(updatedUser, true);
    }
    setUser(updatedUser);
  }, [user]);

  const changeAdminPassword = useCallback(async (currentPassword, newPassword) => {
    const currentUser = auth.currentUser;
    if (!currentUser || !currentUser.email) {
      throw new Error(
        'Fixed admin login credentials are active. Update VITE_ADMIN_PASSWORD or Firebase Auth to change password.'
      );
    }

    const credential = EmailAuthProvider.credential(currentUser.email, currentPassword);
    await reauthenticateWithCredential(currentUser, credential);
    await updatePassword(currentUser, newPassword);
  }, []);

  const value = useMemo(
    () => ({
      user,
      isAuthenticated: !!user,
      loading,
      login,
      logout,
      updateAdminProfile,
      changeAdminPassword,
    }),
    [user, loading, login, logout, updateAdminProfile, changeAdminPassword]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
