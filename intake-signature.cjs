function validSignatureJson(value) {
  if (typeof value !== 'string' || value.length > 50000) return false;
  let signature;
  try { signature = JSON.parse(value); } catch { return false; }
  if (!signature || signature.version !== 1 || !Array.isArray(signature.strokes) || signature.strokes.length < 1 || signature.strokes.length > 40) return false;
  let total = 0;
  for (const stroke of signature.strokes) {
    if (!Array.isArray(stroke) || stroke.length < 1 || stroke.length > 1600) return false;
    total += stroke.length;
    if (total > 1600) return false;
    for (const point of stroke) {
      if (!Array.isArray(point) || point.length !== 2 || point.some(value => typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1)) return false;
    }
  }
  return true;
}

module.exports = { validSignatureJson };
