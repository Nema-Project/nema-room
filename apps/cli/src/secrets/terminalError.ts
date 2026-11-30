import { CodedError, TASK_ERROR } from "@nema/shared";

export function isSecretAclError(error: unknown): boolean {
  return error instanceof CodedError && error.code === TASK_ERROR.secretFileAclUnverifiable;
}

function windowsAclTerminalMessage(file: unknown, acl: unknown): string {
  return `${file}: Cannot verify private Windows ACL (${acl})`;
}

export function storedAclTerminalMessage(message: string): string {
  // Older credential files contain the diagnostic without its structured params.
  const refusal = /^(.+): 无法验证私有 Windows ACL \/ cannot verify private Windows ACL \(([^()]+)\)$/s.exec(message);
  return refusal ? windowsAclTerminalMessage(refusal[1], refusal[2]) : message;
}

const credentialMessages: ReadonlyMap<string, string> = new Map([
  [TASK_ERROR.accountsDirSymlink, "The account directory is a symbolic link and was refused."],
  [TASK_ERROR.byokKeyMissing, "No BYOK API key saved. Pass the key to nema auth byok on standard input."],
  [TASK_ERROR.byokKeySymlink, "The BYOK key file is a symbolic link and was refused."],
  [TASK_ERROR.byokKeyMode, "The BYOK key file mode must be 0600"],
  [TASK_ERROR.byokKeyInvalid, "The BYOK key file contents are invalid. Pass the key to nema auth byok again on standard input."],
  [TASK_ERROR.claudeTokenMissing, "No Claude Code token saved. Run claude setup-token, then pass the token to nema auth claude on standard input."],
  [TASK_ERROR.claudeTokenSymlink, "The Claude Code token file is a symbolic link and was refused."],
  [TASK_ERROR.claudeTokenMode, "The Claude Code token file mode must be 0600"],
]);

export function secretTerminalError(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  if (error instanceof CodedError) {
    if (isSecretAclError(error)) return windowsAclTerminalMessage(error.params?.file, error.params?.acl);
    if (error.code === TASK_ERROR.secretFileSymlink) return `${error.params?.file} is a symbolic link and was refused.`;
    if (error.code === TASK_ERROR.secretFileMode) return `${error.params?.file} file mode must be 0600`;
    return credentialMessages.get(error.code) ?? error.message;
  }
  return error.message;
}
