/**
 * Storm Connect — built-in connectors.
 *
 * Registration goes through the existing `ConnectorRegistry`, so every provider
 * is validated against the Phase 1 contract (methods, capability ids and access
 * classes) before it can be used. Nothing else in the core changes.
 */

import { registerMethodProvider, type ConnectionMethodOption } from '../methods';
import { connectorRegistry, type ConnectorRegistry } from '../registry';
import { AdobeFireflyConnector } from './adobe-firefly';
import { BrowserLoginConnector } from './browser-login';
import { CliConnector, SdkConnector } from './cli';
import { CloudflareConnector } from './cloudflare';
import { GenericHttpConnector } from './generic-http';
import { GitHubConnector } from './github';
import { McpConnector } from './mcp';
import { OpenConnectorConnector } from './openconnector';
import { RenderConnector } from './render';
import { SshSftpConnector } from './ssh-sftp';
import { TelebotHostConnector } from './telebothost';
import { TelegramBotConnector } from './telegram-bot';
import { TelegramMtprotoConnector } from './telegram-mtproto';
import { VercelConnector } from './vercel';

export {
  AdobeFireflyConnector,
  BrowserLoginConnector,
  CliConnector,
  CloudflareConnector,
  GenericHttpConnector,
  GitHubConnector,
  McpConnector,
  OpenConnectorConnector,
  RenderConnector,
  SdkConnector,
  SshSftpConnector,
  TelebotHostConnector,
  TelegramBotConnector,
  TelegramMtprotoConnector,
  VercelConnector,
};

export function builtinConnectors() {
  return [
    new GitHubConnector(),
    new CloudflareConnector(),
    new GenericHttpConnector(),
    new TelebotHostConnector(),
    new VercelConnector(),
    new RenderConnector(),
    new TelegramBotConnector(),
    new TelegramMtprotoConnector(),
    new AdobeFireflyConnector(),
    new SshSftpConnector(),
    new McpConnector(),
    new OpenConnectorConnector(),
    new CliConnector(),
    new SdkConnector(),
    new BrowserLoginConnector(),
  ];
}

let providersRegistered = false;

/**
 * The two connectors whose real method is not a plain stored token declare it
 * here: Adobe Firefly is OAuth 2.0 client-credentials (IMS), and a personal
 * Telegram account is a bridge-side MTProto session with no Worker-side secret.
 */
export function registerIntegrationMethodProviders(): void {
  if (providersRegistered) return;
  providersRegistered = true;

  registerMethodProvider('adobe-firefly', ({ connector, required_capabilities, has_module_runner }) => {
    const covered = coveredCapabilities(connector, required_capabilities);
    const option: ConnectionMethodOption = {
      id: 'oauth2',
      label: 'OAuth 2.0 Server-to-Server (Adobe IMS)',
      description:
        'client_id و client_secret از Adobe Developer Console گرفته می‌شود؛ Connector همان‌ها را در ims-na1 با grant_type=client_credentials به توکن Firefly تبدیل می‌کند و توکن را مهرشده نگه می‌دارد.',
      implemented: true,
      runnable_now: true,
      requires_credential: true,
      requires_provider_setup: true,
      prerequisites: [
        'پروژه Adobe Developer Console با Firefly Services API',
        'client_id در config اتصال (فیلد client_id)',
        'client_secret به‌عنوان اعتبارنامه اتصال',
        'دسترسی scopes: firefly_api, ff_apis',
      ],
      credential_fields: ['client_secret'],
      capabilities: covered,
      limitations: ['توکن IMS حدود ۲۴ ساعت اعتبار دارد؛ تمدید خودکار با refresh انجام می‌شود ولی به client_secret ذخیره‌شده وابسته است.'],
      requires_user_action: true,
      security: 'high',
      score: 95,
      recommended: false,
      unavailable_reason: null,
    };
    return [option];
  });

  registerMethodProvider('telegram-mtproto', ({ connector, required_capabilities, has_module_runner }) => {
    const covered = coveredCapabilities(connector, required_capabilities);
    const option: ConnectionMethodOption = {
      id: 'none',
      label: 'نشست MTProto در Bridge',
      description:
        'حساب شخصی تلگرام از طریق MTProto در Bridge اجرا می‌شود؛ فایل نشست در فضای کاری Bridge با دسترسی 0600 می‌ماند و هیچ نشست یا کدی در Worker ذخیره نمی‌شود.',
      implemented: true,
      runnable_now: has_module_runner,
      requires_credential: false,
      requires_provider_setup: true,
      prerequisites: [
        'TELEGRAM_API_ID و TELEGRAM_API_HASH در محیط Bridge (my.telegram.org/apps)',
        "پکیج telegram (GramJS) نصب‌شده در bridge/",
        'ورود با شماره تلفن و کدی که تلگرام می‌فرستد (session.login_start → session.login_code)',
      ],
      credential_fields: [],
      capabilities: covered,
      limitations: [
        'رمز دو‌مرحله‌ای فقط اگر فعال باشد و فقط در همان چت پرسیده می‌شود؛ ذخیره نمی‌شود.',
        ...(has_module_runner ? [] : ['Bridge در دسترس نیست؛ نشست MTProto ساخته نمی‌شود.']),
      ],
      requires_user_action: true,
      security: 'high',
      score: has_module_runner ? 90 : 40,
      recommended: false,
      unavailable_reason: has_module_runner ? null : 'bridge_unavailable: اجرای MTProto به Bridge نیاز دارد.',
    };
    return [option];
  });
}

function coveredCapabilities(connector: { capabilities: { id: string }[] }, required: string[]): string[] {
  const ids = connector.capabilities.map((capability) => capability.id);
  return required.length === 0 ? ids : ids.filter((id) => required.includes(id));
}

/** Idempotent: registering twice keeps the first instance (tests build their own registry). */
export function registerBuiltinConnectors(registry: ConnectorRegistry = connectorRegistry): ConnectorRegistry {
  for (const connector of builtinConnectors()) {
    if (registry.get(connector.id)) continue;
    registry.register(connector);
  }
  registerIntegrationMethodProviders();
  return registry;
}

registerBuiltinConnectors();
