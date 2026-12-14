// Only the tokenless preview uses the public radar; existing workspaces are unchanged.
export const isPublicWorkspace = (env = process.env) =>
  !env.APP_API_TOKEN && !env.OPERATOR_ORIGIN &&
  !env.OPERATOR_SECRET_SHA256 && !env.OPERATOR_SIGNING_KEY;
