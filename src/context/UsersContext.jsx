import { useState, useCallback, useMemo, useEffect } from 'react';
import {
  collection,
  onSnapshot,
  addDoc,
  setDoc,
  updateDoc,
  deleteDoc,
  doc,
  serverTimestamp,
} from 'firebase/firestore';
import { db, auth } from '../firebase';
import { UsersContext } from './contexts';

function getInitials(name = '') {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return (parts[0][0] + parts[1][0]).toUpperCase();
  }
  return name.slice(0, 2).toUpperCase() || 'U';
}

function parseTimestamp(val) {
  if (!val) return new Date().toISOString();
  if (typeof val.toDate === 'function') {
    try {
      return val.toDate().toISOString();
    } catch {
      // fallback
    }
  }
  if (typeof val === 'number') {
    return new Date(val).toISOString();
  }
  if (val.seconds) {
    return new Date(val.seconds * 1000).toISOString();
  }
  if (typeof val === 'string') {
    return val;
  }
  return new Date().toISOString();
}

export function UsersProvider({ children }) {
  const [users, setUsers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  useEffect(() => {
    try {
      localStorage.removeItem('vibora_user_overrides_v1');
      localStorage.removeItem('vibora_deleted_users_v1');
      localStorage.removeItem('vibora_custom_users_v1');
      localStorage.removeItem('vibora_users');
    } catch {
      // ignore
    }

    const colRef = collection(db, 'users');

    const unsubscribe = onSnapshot(
      colRef,
      (snapshot) => {
        const firestoreData = snapshot.docs
          .filter((docSnap) => {
            const d = docSnap.data();
            return Boolean(
              (d.fullName && String(d.fullName).trim()) ||
                (d.name && String(d.name).trim()) ||
                (d.email && String(d.email).trim()) ||
                (d.username && String(d.username).trim()) ||
                (d.mobile && String(d.mobile).trim()) ||
                (d.phone && String(d.phone).trim())
            );
          })
          .map((docSnap) => {
          const d = docSnap.data();
          const fullName = d.fullName || d.name || 'Unnamed Member';
          const isoDate = parseTimestamp(d.createdAt || d.joinedAt || d.updatedAt);
          const isBlocked =
            Boolean(d.isBlocked) ||
            Boolean(d.isBanned) ||
            Boolean(d.isDisabled) ||
            Boolean(d.accountDisabled) ||
            d.status === 'Blocked';

          return {
            id: docSnap.id,
            uid: d.uid || docSnap.id,
            name: fullName,
            fullName,
            username: d.username
              ? d.username.startsWith('@')
                ? d.username
                : `@${d.username}`
              : `@${fullName.toLowerCase().replace(/\s+/g, '')}`,
            email: d.email || '—',
            phone: d.mobile || d.phone || '—',
            mobile: d.mobile || d.phone || '—',
            dialCode: d.dialCode || '',
            country: d.country || 'Pakistan',
            tagline: d.tagline || '',
            profileImage:
              d.profileImage ||
              d.profilePhoto ||
              d.avatarUrl ||
              d.avatar ||
              d.photoUrl ||
              d.photoURL ||
              d.avatarPath ||
              d.avatarId ||
              d.image ||
              '',
            gender: d.gender || 'Male',
            role: d.role || 'Member',
            status: isBlocked ? 'Blocked' : d.status || 'Active',
            isBlocked,
            blockReason: d.blockReason || '',
            blockedAt: d.blockedAt ? parseTimestamp(d.blockedAt) : null,
            isOnline: Boolean(d.isOnline ?? d.online),
            lastSeen: d.lastSeen ? parseTimestamp(d.lastSeen) : null,
            joinedAt: isoDate,
            createdAt: isoDate,
            updatedAt: d.updatedAt ? parseTimestamp(d.updatedAt) : null,
            initials: d.initials || getInitials(fullName),
            coins:
              typeof d.coins === 'number'
                ? d.coins
                : typeof d.balance === 'number'
                ? d.balance
                : typeof d.tokens === 'number'
                ? d.tokens
                : 0,
            rawDoc: d,
          };
        });

        firestoreData.sort((a, b) => new Date(b.joinedAt) - new Date(a.joinedAt));

        setUsers(firestoreData);
        setLoading(false);
        setError(null);
      },
      (err) => {
        console.error('Firestore users listener error:', err);
        setError(err.message || 'Failed to load users from Firestore.');
        setLoading(false);
      }
    );

    return () => unsubscribe();
  }, []);

  const addUser = useCallback(async (userData) => {
    const name = (userData.fullName || userData.name || 'Member').trim();
    const rawUser =
      userData.username?.replace(/^@/, '').trim() ||
      name.toLowerCase().replace(/\s+/g, '');
    const phone = (userData.mobile || userData.phone || '').trim();
    const blocked = (userData.status || 'Active') === 'Blocked';

    const docRef = doc(collection(db, 'users'));
    await setDoc(docRef, {
      uid: docRef.id,
      fullName: name,
      name,
      username: rawUser,
      email: (userData.email || '').trim(),
      mobile: phone,
      phone,
      country: (userData.country || 'Pakistan').trim(),
      tagline: (userData.tagline || '').trim(),
      role: userData.role || 'Member',
      status: userData.status || 'Active',
      isBlocked: blocked,
      isBanned: blocked,
      isDisabled: blocked,
      accountDisabled: blocked,
      gender: userData.gender || 'Male',
      profileImage: (userData.profileImage || '').trim(),
      initials: getInitials(name),
      coins: typeof userData.coins === 'number' ? userData.coins : 0,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    return docRef.id;
  }, []);

  const updateUser = useCallback(async (id, updates) => {
    const firestorePayload = {};
    const name = (updates.fullName || updates.name || '').trim();

    if (name) {
      firestorePayload.name = name;
      firestorePayload.fullName = name;
      firestorePayload.initials = getInitials(name);
    }
    if (updates.username !== undefined) {
      firestorePayload.username = updates.username.replace(/^@/, '').trim();
    }
    if (updates.email !== undefined) {
      firestorePayload.email = updates.email.trim();
    }
    if (updates.mobile !== undefined || updates.phone !== undefined) {
      const ph = (updates.mobile ?? updates.phone ?? '').toString().trim();
      firestorePayload.mobile = ph;
      firestorePayload.phone = ph;
    }
    if (updates.country !== undefined) {
      firestorePayload.country = updates.country.trim();
    }
    if (updates.tagline !== undefined) {
      firestorePayload.tagline = updates.tagline.trim();
    }
    if (updates.profileImage !== undefined) {
      firestorePayload.profileImage = updates.profileImage.trim();
    }
    if (updates.gender !== undefined) {
      firestorePayload.gender = updates.gender;
    }
    if (updates.role !== undefined) {
      firestorePayload.role = updates.role;
    }
    if (updates.status !== undefined) {
      const blocked = updates.status === 'Blocked';
      firestorePayload.status = updates.status;
      firestorePayload.isBlocked = blocked;
      firestorePayload.isBanned = blocked;
      firestorePayload.isDisabled = blocked;
      firestorePayload.accountDisabled = blocked;
      if (blocked) {
        firestorePayload.isOnline = false;
        firestorePayload.online = false;
        firestorePayload.blockedAt = serverTimestamp();
        firestorePayload.blockReason =
          (updates.blockReason || '').trim() ||
          'Blocked by administrator';
      } else {
        firestorePayload.blockedAt = null;
        firestorePayload.blockReason = '';
        firestorePayload.unblockedAt = serverTimestamp();
      }
    }
    if (updates.coins !== undefined && updates.coins !== '') {
      const coinsVal = Number(updates.coins);
      if (!isNaN(coinsVal) && coinsVal >= 0) {
        firestorePayload.coins = coinsVal;
      }
    }

    firestorePayload.updatedAt = serverTimestamp();

    await updateDoc(doc(db, 'users', id), firestorePayload);
    return true;
  }, []);

  const deleteUser = useCallback(
    async (id) => {
      const targetUser = users.find((item) => item.id === id);
      const targetUid = targetUser?.uid || id;
      const idToken = auth.currentUser
        ? await auth.currentUser.getIdToken().catch(() => null)
        : null;

      if (idToken) {
        try {
          const response = await fetch('/api/delete-user', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${idToken}`,
            },
            body: JSON.stringify({ docId: id, uid: targetUid }),
          });

          const data = await response.json().catch(() => ({}));

          if (response.ok) {
            return {
              firestoreDeleted: true,
              authDeleted: Boolean(data?.authDeleted),
            };
          }

          if (
            response.status === 400 ||
            response.status === 401 ||
            response.status === 403 ||
            response.status >= 500
          ) {
            throw new Error(
              data?.error || `Failed to delete user (HTTP ${response.status}).`
            );
          }
        } catch (err) {
          if (!(err instanceof TypeError)) {
            throw err;
          }
        }
      }

      await deleteDoc(doc(db, 'users', id));
      await deleteDoc(doc(db, 'userspurchases', id)).catch(() => {});
      await deleteDoc(doc(db, 'coin_requests', id)).catch(() => {});
      return {
        firestoreDeleted: true,
        authDeleted: false,
      };
    },
    [users]
  );

  const toggleBlock = useCallback(
    async (id, reason = '') => {
      const u = users.find((item) => item.id === id);
      if (!u) return null;
      const newStatus = u.status === 'Active' ? 'Blocked' : 'Active';
      const isBlocking = newStatus === 'Blocked';

      await updateUser(id, {
        status: newStatus,
        ...(isBlocking ? { blockReason: reason } : {}),
      });

      // Notify mobile app in real time via notifications collection
      addDoc(collection(db, 'notifications'), {
        userId: id,
        type: isBlocking ? 'account_blocked' : 'account_unblocked',
        title: isBlocking ? 'Account Blocked' : 'Account Restored',
        body: isBlocking
          ? reason?.trim() || 'Your account has been blocked by the administrator.'
          : 'Your account has been unblocked and restored.',
        isRead: false,
        read: false,
        createdAt: serverTimestamp(),
      }).catch(() => {});

      return newStatus;
    },
    [users, updateUser]
  );

  const value = useMemo(
    () => ({ users, loading, error, addUser, updateUser, deleteUser, toggleBlock }),
    [users, loading, error, addUser, updateUser, deleteUser, toggleBlock]
  );

  return <UsersContext.Provider value={value}>{children}</UsersContext.Provider>;
}
