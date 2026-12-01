import type { AppConfig } from '../config.ts';
import { GitHubClient } from './client.ts';

/** Cria o cliente do GitHub somente quando todas as credenciais estão configuradas. */
export function buildGithub(config: AppConfig, fetchImpl?: typeof fetch): GitHubClient | null {
  if (!config.githubConfigured) return null;
  return new GitHubClient({
    apiUrl: config.github.apiUrl,
    webUrl: config.github.webUrl,
    appId: config.github.appId,
    privateKey: config.github.privateKey,
    clientId: config.github.clientId,
    clientSecret: config.github.clientSecret,
    fetchImpl,
  });
}
