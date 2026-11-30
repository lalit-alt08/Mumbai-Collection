const transportCode = /^(?:ERR_NETWORK|ERR_BAD_RESPONSE|ERR_BAD_REQUEST|ECONNABORTED|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN)$/i;
const transportMessage = /^(?:request failed with status code\b|network\s*error\b|failed to fetch\b|load failed\b|timeout of \d+\s*ms exceeded\b|(?:http\s+)?(?:502|503|504)\b|bad gateway\b|gateway time-?out\b|service unavailable\b|internal server error\b)/i;
const htmlTag = /<(?:!|\/?[a-z][\w:-]*\b)[^>]*>/i;

function isReadableMessage(message) {
  return (
    typeof message === "string" &&
    message.trim() !== "" &&
    !htmlTag.test(message) &&
    !transportCode.test(message.trim()) &&
    !transportMessage.test(message.trim())
  );
}

export function getFriendlyErrorMessage(error, fallback) {
  const serverMessage = error?.response?.data?.message;
  if (isReadableMessage(serverMessage)) return serverMessage;

  if (error?.response?.status >= 502 || transportCode.test(error?.code ?? "")) {
    return fallback;
  }

  return isReadableMessage(error?.message) ? error.message : fallback;
}
