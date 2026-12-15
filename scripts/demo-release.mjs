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
  const transferTest = "posts a valid transfer and updates both account balances";
  const expected = new Map([
    [transferTest, /503 !== 201/],
    ["isTransferAvailable allows only positive amounts", /false !== true/],
  ]);
  const failures = [...result.output.matchAll(/^not ok \d+ - ([^\r\n]+)\r?$/gm)];
  const count = result.output.match(/^# fail (\d+)\r?$/m);
  if (!intentionalReset || !count || Number(count[1]) !== failures.length ||
      new Set(failures.map((failure) => failure[1])).size !== failures.length ||
      !failures.some((failure) => failure[1] === transferTest)) return false;
  return failures.every((failure) => {
    const nextTest = result.output.indexOf("\n# Subtest:", failure.index);
    const diagnostics = result.output.slice(failure.index, nextTest === -1 ? undefined : nextTest);
    return expected.get(failure[1])?.test(diagnostics) === true;
  });
}
