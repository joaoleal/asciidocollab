import type { PrismaClient } from '@prisma/client';
import pino from 'pino';
import {
  Argon2PasswordHasher,
  HIBPBreachChecker,
  CommonPasswordFileChecker,
  StubEmailSender,
  NodemailerEmailSender,
  CryptoTokenGenerator,
  SessionEncryption,
  PrismaSessionStore,
  SmtpPasswordResetNotifier,
  SmtpEmailChangeNotifier,
  SmtpRegistrationInvitationNotifier,
  SmtpEmailVerificationNotifier,
  InMemoryActiveCloneRegistry,
  PrismaGitCredentialStore,
  PrismaGitCredentialRenewals,
  PrismaRepositoryWebhookRepository,
  PrismaPendingWebhookDeregistrationRepository,
  createWebhookProviderAdapterRegistry,
  MagicByteMediaTypeSniffer,
  StrictSvgValidator,
} from '@asciidocollab/infrastructure';
import type { EmailSender, UploadContentChecks } from '@asciidocollab/domain';
import type { getConfig } from '../config';
import { GitCredentialRenewal } from '../lib/git-credential-renewal';
import type { AppContainer } from '..';

/** Inputs required to construct the domain service container. */
export interface CreateServicesInput {
  /** The application configuration. */
  appConfig: ReturnType<typeof getConfig>;
  /** Prisma client used to construct the session store, or undefined when absent. */
  prisma: PrismaClient | undefined;
  /** Absolute path to the common-password list file. */
  commonPasswordsPath: string;
}

/**
 * Instantiates the full set of domain services (password hashing, breach
 * checking, email sending, token generation, session encryption and notifiers).
 *
 * @param input - The configuration, Prisma client and data-file path.
 * @returns The services container decorated onto the Fastify instance.
 */
export function createServices(input: CreateServicesInput): AppContainer['services'] {
  const { appConfig, prisma, commonPasswordsPath } = input;

  const passwordHasher = new Argon2PasswordHasher({
    memoryCost: appConfig.auth.password.hashMemory,
    timeCost: appConfig.auth.password.hashTime,
    parallelism: appConfig.auth.password.hashParallelism,
  });

  const breachChecker = new HIBPBreachChecker({
    hibpApiUrl: appConfig.auth.breachCheck.hibpApiUrl,
  });

  const commonPasswordChecker = new CommonPasswordFileChecker(commonPasswordsPath);

  let emailSender: EmailSender;
  if (appConfig.auth.email.enabled) {
    if (!appConfig.auth.email.from) {
      throw new Error('ASCIIDOCOLLAB_AUTH_EMAIL_FROM is required when email is enabled');
    }
    emailSender = new NodemailerEmailSender({
      enabled: appConfig.auth.email.enabled,
      host: appConfig.auth.email.smtpHost,
      port: appConfig.auth.email.smtpPort,
      user: appConfig.auth.email.smtpUser,
      password: appConfig.auth.email.smtpPassword,
      from: appConfig.auth.email.from,
    });
  } else {
    emailSender = new StubEmailSender();
  }

  const tokenGenerator = new CryptoTokenGenerator({
    tokenByteLength: appConfig.auth.passwordReset.tokenByteLength,
    tokenExpiry: appConfig.auth.passwordReset.tokenExpiry,
  });

  const sessionEncryption = new SessionEncryption({
    encryptionKey: appConfig.auth.session.encryptionKey,
  });

  const prismaSessionStore = prisma
    ? new PrismaSessionStore(prisma, sessionEncryption)
    : undefined;

  // A dedicated encryption instance, keyed with the dedicated git.credentialEncryptionKey
  // (never the session key above): isolates a leaked session key from also decrypting stored
  // git access tokens.
  const gitCredentialEncryption = new SessionEncryption({
    encryptionKey: appConfig.git.credentialEncryptionKey,
  });

  const gitCredentialStore = prisma
    ? new PrismaGitCredentialStore(prisma, gitCredentialEncryption)
    : undefined;

  const gitCredentialRenewal = prisma
    ? new GitCredentialRenewal({
        renewals: new PrismaGitCredentialRenewals(prisma, gitCredentialEncryption),
        oauth: appConfig.git.oauth,
        logger: pino(),
      })
    : undefined;

  // Each repository's webhook secret is sealed under the same dedicated credential key — the
  // git-worker writes it when it registers the hook, and this process only ever decrypts it to
  // verify an inbound delivery's signature. No provider token is read on that path.
  const repositoryWebhookRepository = prisma
    ? new PrismaRepositoryWebhookRepository(prisma.gitRepositoryWebhook, gitCredentialEncryption)
    : undefined;

  // A deleted project's provider hook is deleted by the git-worker (the one process that may call a
  // provider). This process only copies what that needs — still encrypted — before the deletion
  // cascades it away; it never decrypts it.
  const pendingWebhookDeregistrations = prisma
    ? new PrismaPendingWebhookDeregistrationRepository(prisma, gitCredentialEncryption)
    : undefined;

  const webhookProviderAdapters = createWebhookProviderAdapterRegistry();

  // Another dedicated instance, keyed with git.oauth.stateEncryptionKey — encrypts/decrypts the
  // OAuth guided-connect flow's stateless `state` parameter (never the session or credential key).
  // Config loading (`assertGitOAuthConfigConsistent`) already guarantees this key is set whenever
  // any provider's OAuth is actually configured, so an empty key here only ever occurs when OAuth is
  // unavailable everywhere and this instance is never exercised.
  const gitOAuthStateEncryption = new SessionEncryption({
    encryptionKey: appConfig.git.oauth.stateEncryptionKey,
  });

  const passwordResetNotifier = new SmtpPasswordResetNotifier(
    emailSender,
    appConfig.auth.email.templates.resetRequest.subject,
    appConfig.auth.email.templates.resetRequest.html.replaceAll('{frontendUrl}', appConfig.api.frontendUrl),
  );

  const emailChangeNotifier = new SmtpEmailChangeNotifier(
    emailSender,
    appConfig.auth.email.templates.emailChangeRequest.subject,
    appConfig.auth.email.templates.emailChangeRequest.html.replaceAll('{frontendUrl}', appConfig.api.frontendUrl),
  );

  const registrationInvitationNotifier = new SmtpRegistrationInvitationNotifier(
    emailSender,
    appConfig.auth.invitation.subject,
    appConfig.auth.invitation.htmlTemplate.replaceAll('{frontendUrl}', appConfig.api.frontendUrl),
  );

  const emailVerificationNotifier = new SmtpEmailVerificationNotifier(
    emailSender,
    appConfig.auth.emailVerification.subject,
    appConfig.auth.emailVerification.htmlTemplate.replaceAll('{frontendUrl}', appConfig.api.frontendUrl),
    appConfig.auth.emailVerification.resendSubject,
    appConfig.auth.emailVerification.resendHtmlTemplate.replaceAll('{frontendUrl}', appConfig.api.frontendUrl),
  );

  // Built here and nowhere else: the clone use case is constructed per request,
  // so the one-clone-per-user guard only holds if the registry outlives the use
  // case. The composition root owns that lifetime — a module-level instance would
  // be a static singleton shared by every server in the process instead.
  const activeCloneRegistry = new InMemoryActiveCloneRegistry();

  const uploadChecks: UploadContentChecks = {
    sniffer: new MagicByteMediaTypeSniffer(),
    svgValidator: new StrictSvgValidator({
      maxBytes: appConfig.storage.maxUploadSizeBytes,
      maxDepth: appConfig.agent.svg.maxDepth,
      maxElements: appConfig.agent.svg.maxElements,
    }),
  };

  return {
    passwordHasher,
    uploadChecks,
    breachChecker,
    commonPasswordChecker,
    emailSender,
    tokenGenerator,
    sessionEncryption,
    prismaSessionStore,
    passwordResetNotifier,
    emailChangeNotifier,
    registrationInvitationNotifier,
    emailVerificationNotifier,
    activeCloneRegistry,
    gitCredentialStore,
    gitOAuthStateEncryption,
    repositoryWebhookRepository,
    pendingWebhookDeregistrations,
    gitCredentialRenewal,
    webhookProviderAdapters,
  };
}
