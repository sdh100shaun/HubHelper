/** Looks up a secret value, such as a webhook URL, by name. */
export interface SecretResolver {
  resolve(name: string): Promise<string>;
}

/** Reads secrets from environment variables; used by the local CLI. */
export class EnvSecretResolver implements SecretResolver {
  constructor(private readonly env: NodeJS.ProcessEnv = process.env) {}

  async resolve(name: string): Promise<string> {
    const value = this.env[name];
    if (!value) {
      throw new Error(`Secret "${name}" is not set in the environment`);
    }
    return value;
  }
}
