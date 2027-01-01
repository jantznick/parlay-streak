import { Request, Response, NextFunction } from 'express';
import bcrypt from 'bcrypt';
import Joi from 'joi';
import { randomBytes } from 'crypto';
import prisma from '../config/database';
import { AppError, ValidationError, AuthenticationError } from '../middleware/errorHandler';
import { AUTH_VALIDATION } from '@shared/validation/auth';
import { mailMode, MailResult, sendMagicLinkEmail, sendVerificationEmail, sendPasswordResetEmail } from '../utils/email';
import { adminEmails, isAdminEmail } from '../config/admins';
import { appUrl } from '../config/addresses';
import { deleteAccount as deleteAccountOf, endSessions } from '../services/account.service';
import { houseLoginEmail } from '../utils/houseLogin';
import { logger } from '../utils/logger';

const NOT_SENT = 'We could not send the email. Please try again in a few minutes.';
const ONLY_LOGGED = 'This test copy sends no emails. The link is in its log.';

/** For answers that are about more than the email: never says that it was sent when it was not */
const mailAnswer = (mail: MailResult, sent: string) => ({
  emailSent: mail === 'sent',
  message: mail === 'sent' ? sent : notSentMessage(mail),
});
const notSentMessage = (mail: MailResult) => (mail === 'logged' ? ONLY_LOGGED : NOT_SENT);
const emailNotSent = (message: string) => new AppError(message, 503, 'EMAIL_NOT_SENT');

// Validation schemas using shared constants
/** Email addresses are the same in upper and lower case, and are saved in lower case */
const emailAddress = Joi.string().trim().lowercase().email().required();

/** Asked when an account is made, checked here, and not saved: only that the player said to be old enough */
const ageAnswer = Joi.number()
  .integer()
  .min(AUTH_VALIDATION.age.min)
  .max(AUTH_VALIDATION.age.max)
  .messages({
    'any.required': AUTH_VALIDATION.age.missingMessage,
    'number.min': AUTH_VALIDATION.age.tooYoungMessage,
    '*': AUTH_VALIDATION.age.missingMessage,
  });

const registerSchema = Joi.object({
  username: Joi.string()
    .alphanum()
    .min(AUTH_VALIDATION.username.minLength)
    .max(AUTH_VALIDATION.username.maxLength)
    .required()
    .messages({
      'string.alphanum': AUTH_VALIDATION.username.patternMessage,
    }),
  email: emailAddress,
  password: Joi.string()
    .min(AUTH_VALIDATION.password.minLength)
    .max(AUTH_VALIDATION.password.maxLength)
    .required(),
  age: ageAnswer.required(),
});

const loginSchema = Joi.object({
  email: emailAddress,
  password: Joi.string().required(),
});

const magicLinkSchema = Joi.object({
  email: emailAddress,
  username: Joi.string()
    .alphanum()
    .min(AUTH_VALIDATION.username.minLength)
    .max(AUTH_VALIDATION.username.maxLength)
    .optional()
    .messages({
      'string.alphanum': AUTH_VALIDATION.username.patternMessage,
    }),
  age: ageAnswer.optional(), // needed only if the link makes a new account
});

const forgotPasswordSchema = Joi.object({
  email: emailAddress,
});

const resetPasswordSchema = Joi.object({
  token: Joi.string().required(),
  password: Joi.string()
    .min(AUTH_VALIDATION.password.minLength)
    .max(AUTH_VALIDATION.password.maxLength)
    .required(),
  confirmPassword: Joi.string().required().valid(Joi.ref('password')),
});

const updateUsernameSchema = Joi.object({
  username: Joi.string()
    .alphanum()
    .min(AUTH_VALIDATION.username.minLength)
    .max(AUTH_VALIDATION.username.maxLength)
    .required()
    .messages({
      'string.alphanum': AUTH_VALIDATION.username.patternMessage,
    }),
});

const updateEmailSchema = Joi.object({
  email: emailAddress,
});

const updatePasswordSchema = Joi.object({
  currentPassword: Joi.string().required(),
  newPassword: Joi.string()
    .min(AUTH_VALIDATION.password.minLength)
    .max(AUTH_VALIDATION.password.maxLength)
    .required(),
  confirmPassword: Joi.string().required().valid(Joi.ref('newPassword')),
});

export const register = async (req: Request, res: Response, next: NextFunction) => {
  try {
    // Validate input
    const { error, value } = registerSchema.validate(req.body);
    if (error) {
      throw new ValidationError(error.details[0].message);
    }

    const { username, email, password } = value;

    // Check if user already exists
    const existingUser = await prisma.user.findFirst({
      where: {
        OR: [{ email }, { username }],
      },
    });

    if (existingUser) {
      throw new ValidationError('Username or email already exists');
    }

    // Hash password
    const passwordHash = await bcrypt.hash(password, 12);

    // Generate verification token
    const verificationToken = randomBytes(32).toString('hex');
    const verificationExpires = new Date(Date.now() + 24 * 60 * 60 * 1000); // 24 hours

    // Create user
    const user = await prisma.user.create({
      data: {
        username,
        email,
        passwordHash,
        emailVerificationToken: verificationToken,
        emailVerificationExpires: verificationExpires,
        emailVerified: false,
        ageConfirmedAt: new Date(),
      },
      select: {
        id: true,
        username: true,
        email: true,
        emailVerified: true,
        currentStreak: true,
        longestStreak: true,
        totalPointsEarned: true,
        createdAt: true,
      },
    });

    // Create auth token for tracking
    await prisma.authToken.create({
      data: {
        userId: user.id,
        token: verificationToken,
        tokenType: 'email_verification',
        expiresAt: verificationExpires,
      },
    });

    // Send verification email
    const verificationLink = appUrl(`/verify-email?token=${verificationToken}`);
    const mail = await sendVerificationEmail(email, verificationLink);

    // Set session
    req.session.userId = user.id;
    
    // Explicitly save session to ensure cookie is set
    req.session.save((err) => {
      if (err) {
        return next(err);
      }
      
      res.status(201).json({
        success: true,
        data: { 
          user,
          ...mailAnswer(mail, 'Registration successful. Please check your email to verify your account.'),
        },
      });
    });
  } catch (err) {
    next(err);
  }
};

export const login = async (req: Request, res: Response, next: NextFunction) => {
  try {
    // Validate input
    const { error, value } = loginSchema.validate(req.body);
    if (error) {
      throw new ValidationError(error.details[0].message);
    }

    const { email, password } = value;

    // Find user
    const user = await prisma.user.findUnique({
      where: { email },
    });

    if (!user || !user.passwordHash) {
      throw new AuthenticationError('Invalid email or password');
    }

    // Check password
    const isValid = await bcrypt.compare(password, user.passwordHash);
    if (!isValid) {
      throw new AuthenticationError('Invalid email or password');
    }

    // Set session
    req.session.userId = user.id;
    
    // Log session info for debugging
    logger.info('Setting session', { 
      userId: user.id, 
      sessionId: req.sessionID,
      cookie: req.session.cookie 
    });
    
    // Explicitly save session to ensure cookie is set
    req.session.save((err) => {
      if (err) {
        logger.error('Session save error', { error: err });
        return next(err);
      }
      
      // Log that session was saved
      logger.info('Session saved successfully', { 
        sessionId: req.sessionID,
        cookie: req.session.cookie 
      });
      
      res.json({
        success: true,
        data: {
          user: {
            id: user.id,
            username: user.username,
            email: user.email,
            emailVerified: user.emailVerified,
            currentStreak: user.currentStreak,
            longestStreak: user.longestStreak,
            totalPointsEarned: user.totalPointsEarned,
          },
        },
      });
    });
  } catch (err) {
    next(err);
  }
};

/**
 * Development-only admin login helper
 * 
 * - Enabled only when NODE_ENV is exactly 'development'
 * - Finds (or creates) a user whose email is in ADMIN_EMAILS
 * - Logs the user in by setting the session, without requiring a password
 *
 * This is intended for local development and should NEVER be exposed in production.
 */
export const devLoginAdmin = async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (process.env.NODE_ENV !== 'development') {
      return res.status(403).json({
        success: false,
        error: { message: 'Dev admin login only works in development', code: 'FORBIDDEN' },
      });
    }

    const [targetEmail] = adminEmails();
    if (!targetEmail) {
      throw new ValidationError('ADMIN_EMAILS env variable is not configured');
    }

    // Try to find existing admin user
    let user = await prisma.user.findUnique({
      where: { email: targetEmail },
    });

    // If no user exists, create a basic admin user without a password
    if (!user) {
      const usernameBase = targetEmail.split('@')[0];
      const username =
        usernameBase.length >= AUTH_VALIDATION.username.minLength
          ? usernameBase
          : `${usernameBase}${Math.random().toString(36).substring(2, 8)}`;

      user = await prisma.user.create({
        data: {
          username,
          email: targetEmail,
          passwordHash: null,
          emailVerified: true,
        },
      });
    }

    // Set session
    req.session.userId = user.id;

    logger.info('Dev admin login', {
      userId: user.id,
      email: user.email,
      sessionId: req.sessionID,
    });

    req.session.save((err) => {
      if (err) {
        logger.error('Session save error (devLoginAdmin)', { error: err });
        return next(err);
      }

      return res.json({
        success: true,
        data: {
          user: {
            id: user!.id,
            username: user!.username,
            email: user!.email,
            emailVerified: user!.emailVerified,
            currentStreak: user!.currentStreak,
            longestStreak: user!.longestStreak,
            totalPointsEarned: user!.totalPointsEarned,
          },
        },
      });
    });
  } catch (err) {
    next(err);
  }
};

export const logout = async (req: Request, res: Response, next: NextFunction) => {
  try {
    req.session.destroy((err) => {
      if (err) {
        throw new Error('Failed to logout');
      }
      res.clearCookie('parlay.sid');
      res.json({
        success: true,
        data: { message: 'Logged out successfully' },
      });
    });
  } catch (err) {
    next(err);
  }
};

export const getCurrentUser = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = req.session.userId;

    if (!userId) {
      throw new AuthenticationError('Not authenticated');
    }

    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        username: true,
        email: true,
        emailVerified: true,
        currentStreak: true,
        longestStreak: true,
        totalPointsEarned: true,
        insuranceLocked: true,
        createdAt: true,
      },
    });

    if (!user) {
      throw new AuthenticationError('User not found');
    }

    // At home the login in front of the app can prove the address, so no confirmation link is needed
    if (!user.emailVerified && houseLoginEmail(req) === user.email.toLowerCase()) {
      await prisma.user.update({
        where: { id: user.id },
        data: { emailVerified: true, emailVerificationToken: null, emailVerificationExpires: null },
      });
      user.emailVerified = true;
      logger.info('Email confirmed by the house login', { userId: user.id });
    }

    // Calculate leaderboard rank (1-based position by total points)
    const usersAhead = await prisma.user.count({
      where: {
        totalPointsEarned: {
          gt: user.totalPointsEarned,
        },
      },
    });
    const leaderboardRank = usersAhead + 1;

    // Check if user is admin
    const isAdmin = isAdminEmail(user.email);

    res.json({
      success: true,
      data: { 
        user: {
          ...user,
          leaderboardRank,
          isAdmin,
        },
      },
    });
  } catch (err) {
    next(err);
  }
};

export const requestMagicLink = async (req: Request, res: Response, next: NextFunction) => {
  try {
    // Validate input
    const { error, value } = magicLinkSchema.validate(req.body);
    if (error) {
      throw new ValidationError(error.details[0].message);
    }

    const { email, username, age } = value;

    // Find or create user
    let user = await prisma.user.findUnique({
      where: { email },
    });

    const isNew = !user;
    if (!user) {
      // The sign-in page does not ask for the age, so a new player has to come by the sign-up page
      if (age === undefined) {
        throw new ValidationError('There is no account with this email yet. Please sign up first.');
      }

      // Auto-create user with magic link (no password)
      // Use provided username if available, otherwise generate one
      let finalUsername: string;
      if (username) {
        // Check if username is already taken
        const existingUser = await prisma.user.findUnique({
          where: { username },
        });
        if (existingUser) {
          throw new ValidationError('Username already exists');
        }
        finalUsername = username;
      } else {
        // Not made from the email address: usernames are public on the leaderboards
        finalUsername = `player${randomBytes(5).toString('hex')}`;
      }
      
      user = await prisma.user.create({
        data: {
          username: finalUsername,
          email,
          passwordHash: null, // No password for magic link users
          ageConfirmedAt: new Date(),
        },
      });
    }

    // Generate magic link token
    const token = randomBytes(32).toString('hex');
    const expiresAt = new Date(Date.now() + 15 * 60 * 1000); // 15 minutes

    // Save token to database
    await prisma.authToken.create({
      data: {
        userId: user.id,
        token,
        tokenType: 'magic_link',
        expiresAt,
      },
    });

    // Send email with magic link
    const magicLink = appUrl(`/auth/verify?token=${token}`);
    const mail = await sendMagicLinkEmail(email, magicLink);
    // Take a new account back: nobody can enter it, and it would block signing up with a password
    if (mail === 'failed' && isNew) {
      await prisma.user.deleteMany({ where: { id: user.id, authTokens: { every: { token } } } });
    }
    if (mail !== 'sent') throw emailNotSent(notSentMessage(mail));

    res.json({
      success: true,
      data: { message: 'Magic link sent to your email' },
    });
  } catch (err) {
    next(err);
  }
};

export const verifyMagicLink = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { token } = req.query;

    if (!token || typeof token !== 'string') {
      throw new ValidationError('Invalid token');
    }

    // Find token in database
    const authToken = await prisma.authToken.findUnique({
      where: { token },
      include: { user: true },
    });

    if (!authToken) {
      throw new AuthenticationError('Invalid or expired magic link');
    }

    // Check if token is expired
    if (authToken.expiresAt < new Date()) {
      throw new AuthenticationError('Magic link has expired');
    }

    // Check if token was already used
    if (authToken.usedAt) {
      throw new AuthenticationError('Magic link has already been used');
    }

    // Mark token as used
    await prisma.authToken.update({
      where: { id: authToken.id },
      data: { usedAt: new Date() },
    });

    // Set session
    req.session.userId = authToken.userId;
    
    // Explicitly save session to ensure cookie is set
    req.session.save((err) => {
      if (err) {
        return next(err);
      }
      
      res.json({
        success: true,
        data: {
          user: {
            id: authToken.user.id,
            username: authToken.user.username,
            email: authToken.user.email,
            emailVerified: authToken.user.emailVerified,
            currentStreak: authToken.user.currentStreak,
            longestStreak: authToken.user.longestStreak,
            totalPointsEarned: authToken.user.totalPointsEarned,
          },
        },
      });
    });
  } catch (err) {
    next(err);
  }
};

export const resendVerificationEmail = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = req.session.userId;

    if (!userId) {
      throw new AuthenticationError('Authentication required');
    }

    const user = await prisma.user.findUnique({
      where: { id: userId },
    });

    if (!user) {
      throw new AuthenticationError('User not found');
    }

    if (user.emailVerified) {
      throw new ValidationError('Email is already verified');
    }

    // Generate new verification token
    const verificationToken = randomBytes(32).toString('hex');
    const verificationExpires = new Date(Date.now() + 24 * 60 * 60 * 1000); // 24 hours

    // Invalidate old token
    await prisma.authToken.updateMany({
      where: {
        userId: user.id,
        tokenType: 'email_verification',
        usedAt: null,
      },
      data: {
        usedAt: new Date(), // Mark as used to invalidate
      },
    });

    // Update user with new token
    await prisma.user.update({
      where: { id: user.id },
      data: {
        emailVerificationToken: verificationToken,
        emailVerificationExpires: verificationExpires,
      },
    });

    // Create new auth token
    await prisma.authToken.create({
      data: {
        userId: user.id,
        token: verificationToken,
        tokenType: 'email_verification',
        expiresAt: verificationExpires,
      },
    });

    // Send verification email
    const verificationLink = appUrl(`/verify-email?token=${verificationToken}`);
    const mail = await sendVerificationEmail(user.email, verificationLink);
    if (mail !== 'sent') throw emailNotSent(notSentMessage(mail));

    res.json({
      success: true,
      data: { message: 'Verification email sent' },
    });
  } catch (err) {
    next(err);
  }
};

export const verifyEmail = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { token } = req.query;

    if (!token || typeof token !== 'string') {
      throw new ValidationError('Invalid token');
    }

    // Find auth token first
    const authToken = await prisma.authToken.findUnique({
      where: { token },
      include: { user: true },
    });

    if (!authToken || authToken.tokenType !== 'email_verification') {
      throw new ValidationError('Invalid verification token');
    }

    const user = authToken.user;

    // If email is already verified, log them in and return success (user might be clicking link again)
    if (user.emailVerified) {
      // Set session to log them in
      req.session.userId = user.id;
      
      req.session.save((err) => {
        if (err) {
          return next(err);
        }
        
        return res.json({
          success: true,
          data: { message: 'Email is already verified' },
        });
      });
      return;
    }

    // Check if token was already used - if so, but email isn't verified, that's an error
    if (authToken.usedAt) {
      throw new ValidationError('Verification token has already been used');
    }

    // Check if token is expired
    if (authToken.expiresAt < new Date()) {
      throw new ValidationError('Verification token has expired');
    }

    // Mark token as used
    await prisma.authToken.update({
      where: { id: authToken.id },
      data: { usedAt: new Date() },
    });

    // Mark email as verified
    await prisma.user.update({
      where: { id: user.id },
      data: {
        emailVerified: true,
        emailVerificationToken: null,
        emailVerificationExpires: null,
      },
    });

    // Set session to log them in
    req.session.userId = user.id;
    
    // Explicitly save session to ensure cookie is set
    req.session.save((err) => {
      if (err) {
        return next(err);
      }
      
      res.json({
        success: true,
        data: { message: 'Email verified successfully' },
      });
    });
  } catch (err) {
    next(err);
  }
};

export const forgotPassword = async (req: Request, res: Response, next: NextFunction) => {
  try {
    // Validate input
    const { error, value } = forgotPasswordSchema.validate(req.body);
    if (error) {
      throw new ValidationError(error.details[0].message);
    }

    const { email } = value;

    // Without an email key nothing can be sent to anyone. Said before looking, so it is the same with and without an account.
    if (mailMode() === 'none') throw emailNotSent(NOT_SENT);

    // Find user (don't reveal if user exists for security)
    const user = await prisma.user.findUnique({
      where: { email },
    });

    // Always return success to prevent user enumeration
    // Send email if user exists (including magic-link-only users who want to set a password)
    if (user) {
      // Generate reset token
      const resetToken = randomBytes(32).toString('hex');
      const resetExpires = new Date(Date.now() + 60 * 60 * 1000); // 1 hour

      // Invalidate old reset tokens
      await prisma.authToken.updateMany({
        where: {
          userId: user.id,
          tokenType: 'password_reset',
          usedAt: null,
        },
        data: {
          usedAt: new Date(),
        },
      });

      // Create new reset token
      await prisma.authToken.create({
        data: {
          userId: user.id,
          token: resetToken,
          tokenType: 'password_reset',
          expiresAt: resetExpires,
        },
      });

      // Send reset email
      const resetLink = appUrl(`/reset-password?token=${resetToken}`);
      await sendPasswordResetEmail(email, resetLink);
    }

    // The same answers with and without an account, so also when this one email failed: only the log says that
    if (mailMode() === 'log') throw emailNotSent(`${ONLY_LOGGED} (Only if there is an account with this email.)`);
    res.json({
      success: true,
      data: {
        message: 'If an account exists with this email, a password reset link has been sent',
      },
    });
  } catch (err) {
    next(err);
  }
};

export const resetPassword = async (req: Request, res: Response, next: NextFunction) => {
  try {
    // Validate input
    const { error, value } = resetPasswordSchema.validate(req.body);
    if (error) {
      throw new ValidationError(error.details[0].message);
    }

    const { token, password } = value;

    // Find auth token
    const authToken = await prisma.authToken.findUnique({
      where: { token },
      include: { user: true },
    });

    if (!authToken) {
      throw new ValidationError('Invalid reset token');
    }

    // Check token type
    if (authToken.tokenType !== 'password_reset') {
      throw new ValidationError('Invalid reset token');
    }

    // Check if token is expired
    if (authToken.expiresAt < new Date()) {
      throw new ValidationError('Reset token has expired');
    }

    // Check if token was already used
    if (authToken.usedAt) {
      throw new ValidationError('Reset token has already been used');
    }

    // Hash new password
    const passwordHash = await bcrypt.hash(password, 12);

    // Update user password
    await prisma.user.update({
      where: { id: authToken.userId },
      data: { passwordHash },
    });

    // Mark token as used
    await prisma.authToken.update({
      where: { id: authToken.id },
      data: { usedAt: new Date() },
    });

    // Invalidate all user sessions (force re-login)
    await endSessions(prisma, authToken.userId);

    res.json({
      success: true,
      data: { message: 'Password reset successfully' },
    });
  } catch (err) {
    next(err);
  }
};

export const updateUsername = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = req.session.userId;

    if (!userId) {
      throw new AuthenticationError('Authentication required');
    }

    // Validate input
    const { error, value } = updateUsernameSchema.validate(req.body);
    if (error) {
      throw new ValidationError(error.details[0].message);
    }

    const { username } = value;

    // Check if username is already taken
    const existingUser = await prisma.user.findUnique({
      where: { username },
    });

    if (existingUser && existingUser.id !== userId) {
      throw new ValidationError('Username already exists');
    }

    // Update username
    const user = await prisma.user.update({
      where: { id: userId },
      data: { username },
      select: {
        id: true,
        username: true,
        email: true,
        emailVerified: true,
        currentStreak: true,
        longestStreak: true,
        totalPointsEarned: true,
        createdAt: true,
      },
    });

    res.json({
      success: true,
      data: { user, message: 'Username updated successfully' },
    });
  } catch (err) {
    next(err);
  }
};

export const updateEmail = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = req.session.userId;

    if (!userId) {
      throw new AuthenticationError('Authentication required');
    }

    // Validate input
    const { error, value } = updateEmailSchema.validate(req.body);
    if (error) {
      throw new ValidationError(error.details[0].message);
    }

    const { email } = value;

    // Check if email is already taken
    const existingUser = await prisma.user.findUnique({
      where: { email },
    });

    if (existingUser && existingUser.id !== userId) {
      throw new ValidationError('Email already exists');
    }

    // Get current user
    const currentUser = await prisma.user.findUnique({
      where: { id: userId },
    });

    if (!currentUser) {
      throw new AuthenticationError('User not found');
    }

    // Generate new verification token
    const verificationToken = randomBytes(32).toString('hex');
    const verificationExpires = new Date(Date.now() + 24 * 60 * 60 * 1000); // 24 hours

    // Invalidate old verification tokens
    await prisma.authToken.updateMany({
      where: {
        userId: userId,
        tokenType: 'email_verification',
        usedAt: null,
      },
      data: {
        usedAt: new Date(),
      },
    });

    // Update email and mark as unverified
    const user = await prisma.user.update({
      where: { id: userId },
      data: {
        email,
        emailVerified: false,
        emailVerificationToken: verificationToken,
        emailVerificationExpires: verificationExpires,
      },
      select: {
        id: true,
        username: true,
        email: true,
        emailVerified: true,
        currentStreak: true,
        longestStreak: true,
        totalPointsEarned: true,
        createdAt: true,
      },
    });

    // Create new auth token
    await prisma.authToken.create({
      data: {
        userId: user.id,
        token: verificationToken,
        tokenType: 'email_verification',
        expiresAt: verificationExpires,
      },
    });

    // Send verification email
    const verificationLink = appUrl(`/verify-email?token=${verificationToken}`);
    const mail = await sendVerificationEmail(email, verificationLink);

    res.json({
      success: true,
      data: { user, ...mailAnswer(mail, 'Email updated successfully. Please check your email to verify the new address.') },
    });
  } catch (err) {
    next(err);
  }
};

export const updatePassword = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = req.session.userId;

    if (!userId) {
      throw new AuthenticationError('Authentication required');
    }

    // Validate input
    const { error, value } = updatePasswordSchema.validate(req.body);
    if (error) {
      throw new ValidationError(error.details[0].message);
    }

    const { currentPassword, newPassword } = value;

    // Get user
    const user = await prisma.user.findUnique({
      where: { id: userId },
    });

    if (!user) {
      throw new AuthenticationError('User not found');
    }

    // Check if user has a password (magic link only users don't have passwords)
    if (!user.passwordHash) {
      throw new ValidationError('You cannot change your password. Please set a password first.');
    }

    // Verify current password
    const isPasswordValid = await bcrypt.compare(currentPassword, user.passwordHash);
    if (!isPasswordValid) {
      throw new ValidationError('Current password is incorrect');
    }

    // Hash new password
    const passwordHash = await bcrypt.hash(newPassword, 12);

    // Update password
    await prisma.user.update({
      where: { id: userId },
      data: { passwordHash },
    });

    res.json({
      success: true,
      data: { message: 'Password updated successfully' },
    });
  } catch (err) {
    next(err);
  }
};

/** The player deletes their own account. The app asks once before it calls this. */
export const deleteAccount = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = req.session.userId!;
    if (!(await deleteAccountOf(prisma, userId))) {
      throw new AuthenticationError('User not found');
    }
    logger.info('Account deleted by the player');

    req.session.destroy((err) => {
      if (err) return next(err);
      res.clearCookie('parlay.sid');
      res.json({ success: true, data: { message: 'Your account is deleted' } });
    });
  } catch (err) {
    next(err);
  }
};
