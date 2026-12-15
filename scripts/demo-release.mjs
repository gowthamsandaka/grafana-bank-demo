export const repository = "gowthamsandaka/grafana-bank-demo";
export const policyPath = "src/transfer-policy.ts";
export const healthyPolicy = "return amountCents > 0;";
export const brokenPolicy = "return amountCents < 0;";

export function introduceDefect(source) {
  if (source.split(healthyPolicy).length !== 2 || source.includes(brokenPolicy)) {
    throw new Error("Main is not the expected healthy version. No reset was created.");
  }
  return source.replace(healthyPolicy, brokenPolicy);
}

export function matchesDeliberateDefect(before, after) {
  const normalize = (source) => source.replaceAll("\r\n", "\n").trim();
  return normalize(after) === normalize(introduceDefect(before));
}

export function assertResetPR(pr, reset) {
  if (!reset || pr.baseRefName !== "main" || pr.state !== "OPEN" ||
      pr.headRefOid !== reset.head || pr.number !== reset.number ||
      pr.headRefName !== reset.branch) {
    throw new Error("Reset PR identity changed or it does not target main. Nothing was merged.");
  }
}

export function validationAccepted(result, intentionalReset) {
  if (result.code === 0) return true;
  const failures = [...result.output.matchAll(/^not ok \d+ - (.+)$/gm)].map((match) => match[1]);
  return intentionalReset &&
    /^# fail 1\r?$/m.test(result.output) &&
    failures.length === 1 &&
    failures[0] === "posts a valid transfer and updates both account balances" &&
    /503 !== 201/.test(result.output);
}
