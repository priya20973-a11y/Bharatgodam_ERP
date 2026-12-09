import { NextAuthOptions } from 'next-auth';
import CredentialsProvider from 'next-auth/providers/credentials';
import { getDb } from '@/lib/mongodb';
import bcrypt from 'bcrypt';
import { ObjectId } from 'mongodb';

const nextAuthUrl =
  process.env.NEXTAUTH_URL ||
  (process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : undefined);
const nextAuthSecret = process.env.NEXTAUTH_SECRET;

if (!process.env.NEXTAUTH_URL && nextAuthUrl) {
  process.env.NEXTAUTH_URL = nextAuthUrl;
}

const userProjection = {
  _id: 1,
  email: 1,
  password: 1,
  status: 1,
  role: 1,
  fullName: 1,
  companyName: 1,
  phoneNumber: 1,
  address: 1,
  warehouseLocation: 1,
  gstNumber: 1,
  bankName: 1,
  bankAccountNumber: 1,
  ifscCode: 1,
  bankBranch: 1,
  state: 1,
  isNewRegistration: 1,
  storagePlan: 1,
  coldLanguage: 1,
  permissions: 1,
  assignedWarehouseIds: 1,
  wspPermissions: 1,
  wspId: 1,
};

export const authOptions: NextAuthOptions = {
  providers: [
    CredentialsProvider({
      name: 'Credentials',
      credentials: {
        email: { label: 'Email', type: 'email', placeholder: 'email@example.com' },
        password: { label: 'Password', type: 'password' },
      },
      async authorize(credentials) {
        if (!credentials?.email || !credentials?.password) {
          throw new Error('Email and password are required');
        }

        console.time('Login_Full_Authorize');
        console.time('Login_GetDb');
        const db = await getDb();
        console.timeEnd('Login_GetDb');

        console.time('Login_FindUser');
        const user = await db.collection('users').findOne(
          { email: credentials.email },
          { projection: userProjection }
        );
        console.timeEnd('Login_FindUser');

        if (!user) {
          throw new Error('Invalid email or password');
        }

        // Check if user is active
        if (user.status === 'INACTIVE') {
          throw new Error('Your account has been deactivated. Please contact administrator.');
        }

        console.time('Login_BcryptCompare');
        let isValid = await bcrypt.compare(credentials.password, user.password);
        console.timeEnd('Login_BcryptCompare');

        // Allow login using ADMIN_PASSWORD environment variable in production
        if (!isValid && user.role === 'ADMIN' && process.env.ADMIN_PASSWORD) {
          if (credentials.password === process.env.ADMIN_PASSWORD) {
            isValid = true;
            // Update hash in DB so future logins stay in sync
            bcrypt.hash(credentials.password, 10).then(newHash => {
              db.collection('users').updateOne(
                { _id: user._id },
                { $set: { password: newHash, updatedAt: new Date() } }
              ).catch(e => console.error('Error updating admin password in DB from env:', e));
            }).catch(e => console.error('Error hashing ADMIN_PASSWORD:', e));
          }
        }

        if (!isValid) {
          throw new Error('Invalid email or password');
        }

        // Lazy Re-hashing for passwords with high cost factor
        try {
          const parts = user.password.split('$');
          if (parts.length >= 3) {
            const cost = parseInt(parts[2], 10);
            if (cost > 10) {
              // Fire and forget, don't await this so we don't block login
              bcrypt.hash(credentials.password, 10).then(newHash => {
                db.collection('users').updateOne(
                  { _id: user._id },
                  { $set: { password: newHash } }
                ).catch(e => console.error('Error updating rehashed password', e));
              }).catch(e => console.error('Error rehashing password', e));
            }
          }
        } catch (error) {
          console.error('Error during lazy password rehash', error);
        }

        let userForSession = user;
        
        if (user.role === 'STAFF') {
          // If the user is STAFF, we authenticate them, but load the parent WSP for session data isolation
          const parentWsp = await db.collection('users').findOne(
            { _id: new ObjectId(user.wspId) },
            { projection: userProjection }
          );
          if (!parentWsp) {
            throw new Error('Parent WSP account not found. Please contact administrator.');
          }
          userForSession = parentWsp;
        }

        console.timeEnd('Login_Full_Authorize');
        return {
          id: userForSession._id.toString(),
          email: userForSession.email,
          role: userForSession.role?.toString().toUpperCase(),
          fullName: userForSession.fullName || '',
          companyName: userForSession.companyName || '',
          phoneNumber: userForSession.phoneNumber || '',
          address: userForSession.address || null,
          warehouseLocation: userForSession.warehouseLocation || '',
          gstNumber: userForSession.gstNumber || null,
          bankName: userForSession.bankName || null,
          bankAccountNumber: userForSession.bankAccountNumber || null,
          ifscCode: userForSession.ifscCode || null,
          bankBranch: userForSession.bankBranch || null,
          state: userForSession.state || '',
          isNewRegistration: !!userForSession.isNewRegistration,
          storagePlan: userForSession.storagePlan || 'DRY',
          coldLanguage: userForSession.coldLanguage || 'en',
          
          // Staff properties
          ...(user.role === 'STAFF' ? {
            staffId: user._id.toString(),
            isStaff: true,
            permissions: user.permissions || {},
            assignedWarehouseIds: user.assignedWarehouseIds || [],
          } : {}),
          
          // WSP specific permissions for Dry Storage
          ...(user.role === 'WSP' && userForSession.storagePlan !== 'COLD' ? {
            wspPermissions: userForSession.wspPermissions || {},
          } : {})
        };
      },
    }),
  ],
  session: {
    strategy: 'jwt',
    maxAge: 30 * 24 * 60 * 60, // 30 days
  },
  callbacks: {
    // Append user details to the JWT token
    async jwt({ token, user, trigger, session }) {
      if (trigger === 'update' && session?.coldLanguage) {
        token.coldLanguage = session.coldLanguage;
      }
      
      if (user) {
        token.id = user.id;
        token.role = (user as any).role?.toString().toUpperCase();
        token.fullName = (user as any).fullName || '';
        token.companyName = (user as any).companyName || '';
        token.phoneNumber = (user as any).phoneNumber || '';
        token.address = (user as any).address || null;
        token.warehouseLocation = (user as any).warehouseLocation || '';
        token.gstNumber = (user as any).gstNumber || null;
        token.bankName = (user as any).bankName || null;
        token.bankAccountNumber = (user as any).bankAccountNumber || null;
        token.ifscCode = (user as any).ifscCode || null;
        token.bankBranch = (user as any).bankBranch || null;
        token.state = (user as any).state || '';
        token.isNewRegistration = (user as any).isNewRegistration || false;
        token.storagePlan = (user as any).storagePlan || 'DRY';
        token.coldLanguage = (user as any).coldLanguage || 'en';
        
        if ((user as any).isStaff) {
          token.staffId = (user as any).staffId;
          token.isStaff = true;
          token.permissions = (user as any).permissions;
          token.assignedWarehouseIds = (user as any).assignedWarehouseIds;
        }
        
        if ((user as any).role === 'WSP' && (user as any).storagePlan !== 'COLD') {
          token.wspPermissions = (user as any).wspPermissions || {};
        }
      }
      return token;
    },
    // Pass the token details to the Client Session object
    async session({ session, token }) {
      if (session?.user) {
        (session.user as any).id = token.id;
        (session.user as any).role = token.role;
        (session.user as any).fullName = token.fullName;
        (session.user as any).companyName = token.companyName;
        (session.user as any).phoneNumber = token.phoneNumber;
        (session.user as any).address = token.address || null;
        (session.user as any).warehouseLocation = token.warehouseLocation;
        (session.user as any).gstNumber = token.gstNumber;
        (session.user as any).bankName = token.bankName || null;
        (session.user as any).bankAccountNumber = token.bankAccountNumber || null;
        (session.user as any).ifscCode = token.ifscCode || null;
        (session.user as any).bankBranch = token.bankBranch || null;
        (session.user as any).state = token.state || '';
        (session.user as any).isNewRegistration = token.isNewRegistration || false;
        (session.user as any).storagePlan = token.storagePlan || 'DRY';
        (session.user as any).coldLanguage = token.coldLanguage || 'en';
        
        if (token.isStaff) {
          (session.user as any).staffId = token.staffId;
          (session.user as any).isStaff = true;
          (session.user as any).permissions = token.permissions;
          (session.user as any).assignedWarehouseIds = token.assignedWarehouseIds;

          if (token.staffId && ObjectId.isValid(String(token.staffId))) {
            try {
              const db = await getDb();
              const staffDoc = await db.collection('users').findOne(
                { _id: new ObjectId(String(token.staffId)) },
                { projection: { permissions: 1, assignedWarehouseIds: 1, status: 1 } }
              );
              if (!staffDoc || staffDoc.status === 'INACTIVE') {
                (session.user as any).permissions = {};
                (session.user as any).assignedWarehouseIds = [];
              } else {
                (session.user as any).permissions = staffDoc.permissions || {};
                (session.user as any).assignedWarehouseIds = staffDoc.assignedWarehouseIds || [];
              }
            } catch (err) {
              console.error('Error refreshing staff permissions in session:', err);
            }
          }
        }
        
        if (token.role === 'WSP' && token.storagePlan !== 'COLD') {
          (session.user as any).wspPermissions = token.wspPermissions || {};
        }
      }
      return session;
    },
  },
  pages: {
    signIn: '/', // Specify your custom login page route
  },
  secret: nextAuthSecret,
};

if (process.env.NODE_ENV === 'production' && !nextAuthUrl) {
  throw new Error('Invalid/Missing environment variable: "NEXTAUTH_URL" in production');
}

if (!nextAuthSecret) {
  throw new Error('Invalid/Missing environment variable: "NEXTAUTH_SECRET"');
}

function getNextAuthUrlFromVercel() {
  const vercelUrl = process.env.VERCEL_URL;
  if (!vercelUrl) return undefined;
  return vercelUrl.startsWith('http') ? vercelUrl : `https://${vercelUrl}`;
}
