// Separar la voz con IA: Demucs v4 (HTDemucs, Meta) con ONNX Runtime Web.
// Mismo motor que "Quitar voz" de AutoMix: si ya lo bajaste ahí (mismo sitio), aquí no se vuelve a bajar.
// Código de Demucs basado en demucs-js de Kevin Gibbons (MIT).
const yieldUI = () => new Promise(r => setTimeout(r, 0));
const MODEL = { size: 174263526, tgz: 'https://registry.npmjs.org/demucs/-/demucs-1.0.0.tgz', tgzSize: 98176342, path: 'package/htdemucs.onnx' };
const ORT_TGZ = 'https://registry.npmjs.org/onnxruntime-web/-/onnxruntime-web-1.23.0.tgz';
const ORT_MJS = [new URL('../vendor/ort.webgpu.bundle.min.mjs', import.meta.url).href, 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.23.0/dist/ort.webgpu.bundle.min.mjs'];
let progress = () => {};

async function cacheGet(key) { try { const c = await caches.open('amx-ia'); const r = await c.match(key); return r ? new Uint8Array(await r.arrayBuffer()) : null; } catch { return null; } }
async function cachePut(key, bytes) { try { const c = await caches.open('amx-ia'); await c.put(key, new Response(bytes)); } catch (e) { console.warn('no se pudo guardar', key, e); } }
async function fetchProgress(url, total, onP, signal) {
  const r = await fetch(url, {signal}); if (!r.ok) throw new Error('HTTP ' + r.status);
  const len = +r.headers.get('content-length') || total; let got = 0;
  return r.body.pipeThrough(new TransformStream({ transform(c, ctl) { got += c.length; onP(Math.min(1, got / len)); ctl.enqueue(c); } }));
}
async function untarFile(stream, wanted, size, signal) {
  // lee un .tar en streaming y devuelve solo el archivo pedido
  const reader = stream.getReader(); let buf = new Uint8Array(0), out = null, need = 0, skip = 0, filled = 0;
  const take = n => { const r = buf.subarray(0, n); buf = buf.subarray(n); return r; };
  while (true) {
    if (signal?.aborted) { reader.cancel(); throw new DOMException('cancelado', 'AbortError'); }
    if (out) { const m = Math.min(need - filled, buf.length); out.set(buf.subarray(0, m), filled); filled += m; buf = buf.subarray(m);
      if (filled === need) { reader.cancel(); return out; } }
    else if (skip) { const m = Math.min(skip, buf.length); buf = buf.subarray(m); skip -= m; }
    else if (buf.length >= 512) {
      const h = take(512); const name = new TextDecoder().decode(h.subarray(0, 100)).replace(/\0.*$/s, '');
      if (!name) throw new Error('No encontré el modelo en el paquete');
      const sz = parseInt(new TextDecoder().decode(h.subarray(124, 136)).replace(/\0.*$/s, '').trim(), 8) || 0;
      if (name === wanted) { out = new Uint8Array(sz); need = sz; filled = 0; if (!sz) return out; }
      else skip = Math.ceil(sz / 512) * 512;
      continue;
    }
    const {done, value} = await reader.read(); if (done) throw new Error('La descarga del modelo se cortó');
    if (buf.length) { const nb = new Uint8Array(buf.length + value.length); nb.set(buf); nb.set(value, buf.length); buf = nb; } else buf = value;
  }
}
async function fetchParts(urls, onP, signal) {
  const chunks = []; let tot = 0;
  for (let i = 0; i < urls.length; i++) {
    const r = await fetch(urls[i], {signal}); if (!r.ok) throw new Error('HTTP ' + r.status + ' en ' + urls[i]);
    const b = new Uint8Array(await r.arrayBuffer()); chunks.push(b); tot += b.length; onP((i + 1) / urls.length);
  }
  const out = new Uint8Array(tot); let o = 0; for (const c of chunks) { out.set(c, o); o += c.length; } return out;
}
async function getModel(signal) {
  let m = await cacheGet('/amx-ia/htdemucs.onnx');
  if (m && m.length === MODEL.size) return m;
  progress('Descargando la IA que separa la voz (solo la primera vez)…', 0, '98 MB. Después funciona sin internet.');
  const raw = await fetchProgress(MODEL.tgz, MODEL.tgzSize, f => progress(null, f, `${Math.round(f * 98)} de 98 MB · solo la primera vez`), signal);
  m = await untarFile(raw.pipeThrough(new DecompressionStream('gzip')), MODEL.path, MODEL.size, signal);
  if (m.length !== MODEL.size) throw new Error('El modelo llegó incompleto, intenta de nuevo');
  await cachePut('/amx-ia/htdemucs.onnx', m);
  return m;
}
async function getOrt(signal) {
  let wasm = await cacheGet('/amx-ia/ort.wasm');
  if (!wasm) {
    progress('Descargando el motor de IA (solo la primera vez)…', 0, '25 MB');
    const raw = await fetchProgress(ORT_TGZ, 25486404, f => progress(null, f, `${Math.round(f * 25)} de 25 MB · solo la primera vez`), signal);
    wasm = await untarFile(raw.pipeThrough(new DecompressionStream('gzip')), 'package/dist/ort-wasm-simd-threaded.asyncify.wasm', 0, signal);
    await cachePut('/amx-ia/ort.wasm', wasm);
  }
  return wasm;
}

const Demix = (() => {
/**
 * Cooley-Tukey FFT algorithm
 */
function fft(realInput, imagInput = null) {
    const n = realInput.length;
    // Check if power of 2
    if ((n & (n - 1)) !== 0) {
        throw new Error('FFT size must be power of 2');
    }
    const real = new Float32Array(realInput);
    const imag = imagInput ? new Float32Array(imagInput) : new Float32Array(n);
    // Bit-reversal permutation
    let j = 0;
    for (let i = 0; i < n - 1; i++) {
        if (i < j) {
            [real[i], real[j]] = [real[j], real[i]];
            [imag[i], imag[j]] = [imag[j], imag[i]];
        }
        let k = n >> 1;
        while (k <= j) {
            j -= k;
            k >>= 1;
        }
        j += k;
    }
    // Cooley-Tukey decimation-in-time
    for (let len = 2; len <= n; len <<= 1) {
        const halfLen = len >> 1;
        const angle = (-2 * Math.PI) / len;
        for (let i = 0; i < n; i += len) {
            let wr = 1, wi = 0;
            for (let j = 0; j < halfLen; j++) {
                const k = i + j;
                const l = k + halfLen;
                const tr = wr * real[l] - wi * imag[l];
                const ti = wr * imag[l] + wi * real[l];
                real[l] = real[k] - tr;
                imag[l] = imag[k] - ti;
                real[k] += tr;
                imag[k] += ti;
                const wtemp = wr;
                wr = wtemp * Math.cos(angle) - wi * Math.sin(angle);
                wi = wtemp * Math.sin(angle) + wi * Math.cos(angle);
            }
        }
    }
    return { real, imag };
}
/**
 * Inverse FFT
 */
function ifft(realInput, imagInput) {
    const n = realInput.length;
    // IFFT = conj(FFT(conj(x))) / n
    // Conjugate input
    const imagConj = new Float32Array(n);
    for (let i = 0; i < n; i++) {
        imagConj[i] = -imagInput[i];
    }
    // Forward FFT
    const result = fft(realInput, imagConj);
    // Conjugate and normalize output
    for (let i = 0; i < n; i++) {
        result.real[i] /= n;
        result.imag[i] = -result.imag[i] / n;
    }
    return result;
}
function hannWindow(n) {
    const window = new Float32Array(n);
    for (let i = 0; i < n; i++) {
        window[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / n));
    }
    return window;
}
/**
 * Pad array with reflect mode
 * Matches PyTorch's F.pad with mode='reflect'
 */
function padReflect(arr, padLeft, padRight) {
    const length = arr.length;
    const newLength = length + padLeft + padRight;
    const result = new Float32Array(newLength);
    // Copy original data
    for (let i = 0; i < length; i++) {
        result[padLeft + i] = arr[i];
    }
    // Reflect left
    for (let i = 0; i < padLeft; i++) {
        const srcIdx = padLeft - i;
        result[i] = result[srcIdx];
    }
    // Reflect right
    for (let i = 0; i < padRight; i++) {
        const dstIdx = padLeft + length + i;
        const srcIdx = padLeft + length - 2 - i;
        result[dstIdx] = result[srcIdx];
    }
    return result;
}
/**
 * Pad1d - matches Python's pad1d function
 */
function pad1d(x, paddings, mode = 'constant') {
    const length = x.shape[x.shape.length - 1];
    const [paddingLeft, paddingRight] = paddings;
    let xData = x.data;
    let xShape = x.shape;
    let actualPaddingLeft = paddingLeft;
    let actualPaddingRight = paddingRight;
    // Handle reflect mode with small input
    if (mode === 'reflect') {
        const maxPad = Math.max(paddingLeft, paddingRight);
        if (length <= maxPad) {
            const extraPad = maxPad - length + 1;
            const extraPadRight = Math.min(paddingRight, extraPad);
            const extraPadLeft = extraPad - extraPadRight;
            // First pad with zeros
            const shape = [...xShape];
            shape[shape.length - 1] = length + extraPadLeft + extraPadRight;
            const totalSize = shape.reduce((a, b) => a * b, 1);
            const tempData = new Float32Array(totalSize);
            const outerSize = totalSize / shape[shape.length - 1];
            const newLength = shape[shape.length - 1];
            for (let i = 0; i < outerSize; i++) {
                for (let j = 0; j < length; j++) {
                    tempData[i * newLength + extraPadLeft + j] = xData[i * length + j];
                }
            }
            xData = tempData;
            xShape = shape;
            actualPaddingLeft = paddingLeft - extraPadLeft;
            actualPaddingRight = paddingRight - extraPadRight;
        }
    }
    const currentLength = xShape[xShape.length - 1];
    const shape = [...xShape];
    shape[shape.length - 1] = currentLength + actualPaddingLeft + actualPaddingRight;
    const totalSize = shape.reduce((a, b) => a * b, 1);
    const out = new Float32Array(totalSize);
    const outerSize = totalSize / shape[shape.length - 1];
    const outputLength = shape[shape.length - 1];
    for (let i = 0; i < outerSize; i++) {
        const srcOffset = i * currentLength;
        const dstOffset = i * outputLength;
        if (mode === 'constant') {
            // Copy data with zero padding
            for (let j = 0; j < currentLength; j++) {
                out[dstOffset + actualPaddingLeft + j] = xData[srcOffset + j];
            }
        }
        else if (mode === 'reflect') {
            // Extract slice for this outer dimension
            const slice = xData.slice(srcOffset, srcOffset + currentLength);
            const padded = padReflect(slice, actualPaddingLeft, actualPaddingRight);
            for (let j = 0; j < outputLength; j++) {
                out[dstOffset + j] = padded[j];
            }
        }
    }
    return { data: out, shape: shape };
}
/**
 * STFT - Short-Time Fourier Transform
 * Matches PyTorch's torch.stft behavior
 */
function stft(x, nFft, hopLength, window, normalized = true, center = true, padMode = 'reflect') {
    // x is {data, shape} where shape is [batch, length]
    const [batch, length] = x.shape;
    let inputData = x.data;
    let inputLength = length;
    // Center padding
    if (center) {
        const pad = Math.floor(nFft / 2);
        const padded = pad1d(x, [pad, pad], padMode);
        inputData = padded.data;
        inputLength = padded.shape[padded.shape.length - 1];
    }
    // Calculate number of frames
    const numFrames = Math.floor((inputLength - nFft) / hopLength) + 1;
    const numFreqs = Math.floor(nFft / 2) + 1;
    // Output: [batch, freqs, frames] complex
    const realOut = new Float32Array(batch * numFreqs * numFrames);
    const imagOut = new Float32Array(batch * numFreqs * numFrames);
    // Normalization factor
    const norm = normalized ? 1.0 / Math.sqrt(nFft) : 1.0;
    for (let b = 0; b < batch; b++) {
        for (let frame = 0; frame < numFrames; frame++) {
            const frameStart = frame * hopLength;
            // Apply window and prepare for FFT
            const frameData = new Float32Array(nFft);
            for (let i = 0; i < nFft; i++) {
                const idx = b * inputLength + frameStart + i;
                frameData[i] = inputData[idx] * window[i] * norm;
            }
            // Compute FFT
            const { real, imag } = fft(frameData);
            // Store only positive frequencies (up to Nyquist)
            for (let freq = 0; freq < numFreqs; freq++) {
                const outIdx = b * numFreqs * numFrames + freq * numFrames + frame;
                realOut[outIdx] = real[freq];
                imagOut[outIdx] = imag[freq];
            }
        }
    }
    return {
        real: { data: realOut, shape: [batch, numFreqs, numFrames] },
        imag: { data: imagOut, shape: [batch, numFreqs, numFrames] },
    };
}
function spectro(x, nFft = 512, hopLength = null) {
    if (hopLength === null) {
        hopLength = Math.floor(nFft / 4);
    }
    // x has shape [..., length]
    const originalShape = x.shape;
    const length = originalShape[originalShape.length - 1];
    // Reshape to [batch, length]
    const otherSize = x.data.length / length;
    const reshapedX = {
        data: x.data,
        shape: [otherSize, length],
    };
    const window = hannWindow(nFft);
    const result = stft(reshapedX, nFft, hopLength, window, true, true, 'reflect');
    // Reshape back to [..., freqs, frames]
    const [batch, freqs, frames] = result.real.shape;
    const outputShape = [...originalShape.slice(0, -1), freqs, frames];
    return {
        real: { data: result.real.data, shape: outputShape },
        imag: { data: result.imag.data, shape: outputShape },
    };
}
function spec(x) {
    const hl = 1024;
    // le = ceil(x.shape[-1] / hl)
    const lastDimLength = x.shape[x.shape.length - 1];
    const le = Math.ceil(lastDimLength / hl);
    // pad = hl // 2 * 3
    const pad = Math.floor(hl / 2) * 3;
    // Pad input
    const paddingRight = pad + le * hl - lastDimLength;
    const paddedX = pad1d(x, [pad, paddingRight], 'reflect');
    // Compute spectrogram
    const z = spectro(paddedX, 4096, hl);
    // z[..., :-1, :] - remove last frequency bin
    const zShape = z.real.shape;
    const newFreqs = zShape[zShape.length - 2] - 1;
    const frames = zShape[zShape.length - 1];
    const outerSize = z.real.data.length / (zShape[zShape.length - 2] * frames);
    const newShape = [...zShape];
    newShape[newShape.length - 2] = newFreqs;
    const newSize = newShape.reduce((a, b) => a * b, 1);
    const newReal = new Float32Array(newSize);
    const newImag = new Float32Array(newSize);
    for (let i = 0; i < outerSize; i++) {
        for (let freq = 0; freq < newFreqs; freq++) {
            for (let frame = 0; frame < frames; frame++) {
                const oldIdx = i * zShape[zShape.length - 2] * frames + freq * frames + frame;
                const newIdx = i * newFreqs * frames + freq * frames + frame;
                newReal[newIdx] = z.real.data[oldIdx];
                newImag[newIdx] = z.imag.data[oldIdx];
            }
        }
    }
    // z[..., 2:2+le] - slice frames
    const slicedShape = [...newShape];
    slicedShape[slicedShape.length - 1] = le;
    const slicedSize = slicedShape.reduce((a, b) => a * b, 1);
    const slicedReal = new Float32Array(slicedSize);
    const slicedImag = new Float32Array(slicedSize);
    for (let i = 0; i < outerSize; i++) {
        for (let freq = 0; freq < newFreqs; freq++) {
            for (let frame = 0; frame < le; frame++) {
                const srcIdx = i * newFreqs * frames + freq * frames + (2 + frame);
                const dstIdx = i * newFreqs * le + freq * le + frame;
                slicedReal[dstIdx] = newReal[srcIdx];
                slicedImag[dstIdx] = newImag[srcIdx];
            }
        }
    }
    return {
        real: { data: slicedReal, shape: slicedShape },
        imag: { data: slicedImag, shape: slicedShape },
    };
}
function magnitude(z) {
    // z is complex with shape [B, C, Fr, T]
    const [B, C, Fr, T] = z.real.shape;
    // view_as_real adds a dimension of size 2 at the end: [B, C, Fr, T, 2]
    // permute(0, 1, 4, 2, 3) -> [B, C, 2, Fr, T]
    // reshape to [B, C*2, Fr, T]
    const outShape = [B, C * 2, Fr, T];
    const outSize = B * C * 2 * Fr * T;
    const out = new Float32Array(outSize);
    for (let b = 0; b < B; b++) {
        for (let c = 0; c < C; c++) {
            for (let fr = 0; fr < Fr; fr++) {
                for (let t = 0; t < T; t++) {
                    const srcIdx = b * C * Fr * T + c * Fr * T + fr * T + t;
                    // Real part goes to channel c*2
                    const dstIdxReal = b * (C * 2) * Fr * T + c * 2 * Fr * T + fr * T + t;
                    out[dstIdxReal] = z.real.data[srcIdx];
                    // Imag part goes to channel c*2+1
                    const dstIdxImag = b * (C * 2) * Fr * T + (c * 2 + 1) * Fr * T + fr * T + t;
                    out[dstIdxImag] = z.imag.data[srcIdx];
                }
            }
        }
    }
    return { data: out, shape: outShape };
}
/**
 * ISTFT - Inverse Short-Time Fourier Transform
 * Matches PyTorch's torch.istft behavior
 */
function istft(z, nFft, hopLength, window, normalized = true, length = null, center = true) {
    // z is complex with shape [batch, freqs, frames]
    const [batch, freqs, numFrames] = z.real.shape;
    if (2 * freqs - 2 !== nFft) {
        throw new Error(`Expected freqs = nFft/2 + 1, got freqs=${freqs}, nFft=${nFft}`);
    }
    // Calculate output length
    let outputLength;
    if (length !== null) {
        outputLength = length;
    }
    else {
        outputLength = nFft + (numFrames - 1) * hopLength;
    }
    // Account for center padding
    if (center) {
        outputLength -= nFft;
    }
    // Initialize output
    const output = new Float32Array(batch * outputLength);
    const windowSum = new Float32Array(batch * outputLength);
    // Normalization factor
    const norm = normalized ? Math.sqrt(nFft) : 1.0;
    for (let b = 0; b < batch; b++) {
        for (let frame = 0; frame < numFrames; frame++) {
            // Reconstruct full FFT spectrum (including negative frequencies)
            const fullReal = new Float32Array(nFft);
            const fullImag = new Float32Array(nFft);
            // Positive frequencies (0 to Nyquist)
            for (let freq = 0; freq < freqs; freq++) {
                const idx = b * freqs * numFrames + freq * numFrames + frame;
                fullReal[freq] = z.real.data[idx];
                fullImag[freq] = z.imag.data[idx];
            }
            // Negative frequencies (conjugate symmetry)
            for (let freq = freqs; freq < nFft; freq++) {
                const mirrorFreq = nFft - freq;
                fullReal[freq] = fullReal[mirrorFreq];
                fullImag[freq] = -fullImag[mirrorFreq];
            }
            // Inverse FFT
            const frameData = ifft(fullReal, fullImag);
            // Apply window and overlap-add
            const frameStart = frame * hopLength - (center ? nFft / 2 : 0);
            for (let i = 0; i < nFft; i++) {
                const outputIdx = frameStart + i;
                if (outputIdx >= 0 && outputIdx < outputLength) {
                    const globalIdx = b * outputLength + outputIdx;
                    output[globalIdx] += frameData.real[i] * window[i] * norm;
                    windowSum[globalIdx] += window[i] * window[i];
                }
            }
        }
    }
    // Normalize by window sum
    for (let i = 0; i < output.length; i++) {
        if (windowSum[i] > 1e-8) {
            output[i] /= windowSum[i];
        }
    }
    return {
        data: output,
        shape: [batch, outputLength],
    };
}
function ispectro(z, hopLength = null, length = null) {
    // z has shape [..., freqs, frames] with real and imag
    const originalShape = z.real.shape;
    const freqs = originalShape[originalShape.length - 2];
    const frames = originalShape[originalShape.length - 1];
    const nFft = 2 * freqs - 2;
    if (hopLength === null) {
        hopLength = Math.floor(nFft / 4);
    }
    // Reshape to [batch, freqs, frames]
    const otherSize = z.real.data.length / (freqs * frames);
    const reshapedZ = {
        real: { data: z.real.data, shape: [otherSize, freqs, frames] },
        imag: { data: z.imag.data, shape: [otherSize, freqs, frames] },
    };
    const window = hannWindow(nFft);
    const result = istft(reshapedZ, nFft, hopLength, window, true, length, true);
    // Reshape back to [..., length]
    const outputLength = result.shape[1];
    const outputShape = [...originalShape.slice(0, -2), outputLength];
    return {
        data: result.data,
        shape: outputShape,
    };
}
/**
 * Pad complex tensor on frequency or time dimensions
 */
function padComplex(z, padFreq, padTime) {
    const shape = z.real.shape;
    const ndim = shape.length;
    // padFreq is [left, right] for second-to-last dimension
    // padTime is [left, right] for last dimension
    const [padFreqLeft, padFreqRight] = padFreq;
    const [padTimeLeft, padTimeRight] = padTime;
    const oldFreqs = shape[ndim - 2];
    const oldFrames = shape[ndim - 1];
    const newFreqs = oldFreqs + padFreqLeft + padFreqRight;
    const newFrames = oldFrames + padTimeLeft + padTimeRight;
    const newShape = [...shape];
    newShape[ndim - 2] = newFreqs;
    newShape[ndim - 1] = newFrames;
    const totalSize = newShape.reduce((a, b) => a * b, 1);
    const newReal = new Float32Array(totalSize);
    const newImag = new Float32Array(totalSize);
    const outerSize = totalSize / (newFreqs * newFrames);
    for (let i = 0; i < outerSize; i++) {
        for (let freq = 0; freq < oldFreqs; freq++) {
            for (let frame = 0; frame < oldFrames; frame++) {
                const oldIdx = i * oldFreqs * oldFrames + freq * oldFrames + frame;
                const newIdx = i * newFreqs * newFrames + (freq + padFreqLeft) * newFrames + (frame + padTimeLeft);
                newReal[newIdx] = z.real.data[oldIdx];
                newImag[newIdx] = z.imag.data[oldIdx];
            }
        }
    }
    return {
        real: { data: newReal, shape: newShape },
        imag: { data: newImag, shape: newShape },
    };
}
function ispec(z, length) {
    const hl = 1024;
    // z = F.pad(z, (0, 0, 0, 1)) - pad frequency dimension by 1 on the right
    let paddedZ = padComplex(z, [0, 1], [0, 0]);
    // z = F.pad(z, (2, 2)) - pad time dimension by 2 on each side
    paddedZ = padComplex(paddedZ, [0, 0], [2, 2]);
    // Compute parameters
    const pad = Math.floor(hl / 2) * 3;
    const le = hl * Math.ceil(length / hl) + 2 * pad;
    // Inverse spectrogram
    const x = ispectro(paddedZ, hl, le);
    // Crop to desired length: x[..., pad: pad + length]
    const shape = x.shape;
    const lastDim = shape.length - 1;
    const totalLength = shape[lastDim];
    const newShape = [...shape];
    newShape[lastDim] = length;
    const totalSize = newShape.reduce((a, b) => a * b, 1);
    const newData = new Float32Array(totalSize);
    const outerSize = totalSize / length;
    for (let i = 0; i < outerSize; i++) {
        for (let j = 0; j < length; j++) {
            const oldIdx = i * totalLength + pad + j;
            const newIdx = i * length + j;
            newData[newIdx] = x.data[oldIdx];
        }
    }
    return { data: newData, shape: newShape };
}

  const SEG = Math.floor(7.8 * 44100), OVERLAP = 0.25;
  let ort = null, session = null, provider = '';
  async function load(wasmBytes, modelBytes, log) {
    if (session) return provider;
    for (const u of ORT_MJS) { if (ort) break; try { ort = await import(new URL(u, location.href).href); } catch (e) { console.warn('ORT', u, e); } }
    if (!ort) throw new Error('No pude cargar el motor de IA. Revisa tu internet.');
    ort.env.wasm.wasmBinary = wasmBytes.buffer.byteLength === wasmBytes.length ? wasmBytes.buffer : wasmBytes.slice().buffer;
    ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 2) : 1;
    const tries = navigator.gpu && !self.FORCE_WASM ? ['webgpu', 'wasm'] : ['wasm']; let err;
    for (const ep of tries) {
      try { log('Preparando la IA (' + (ep === 'webgpu' ? 'GPU' : 'CPU') + ')…');
        session = await ort.InferenceSession.create(modelBytes, {executionProviders:[ep], graphOptimizationLevel:'all'}); provider = ep; return provider; }
      catch (e) { err = e; console.warn('ORT', ep, e); }
    }
    throw err;
  }
  async function inferChunk(mix) {
    const z = spec({data: mix, shape: [1, 2, SEG]}), mag = magnitude(z), names = session.inputNames;
    const res = await session.run({[names[0]]: new ort.Tensor('float32', mix, [1, 2, SEG]), [names[1]]: new ort.Tensor('float32', mag.data, mag.shape)});
    const outX = res[session.outputNames[0]], outXt = res[session.outputNames[1]];
    const [, , C, Fr, T] = outX.dims, plane = Fr * T, half = C / 2, X = outX.data;
    const re = new Float32Array(half * plane), im = new Float32Array(half * plane);
    for (let c = 0; c < half; c++) {                                     // solo la voz (fuente 3)
      const r0 = (3 * C + c * 2) * plane, i0 = r0 + plane, o = c * plane;
      for (let k = 0; k < plane; k++) { re[o + k] = X[r0 + k]; im[o + k] = X[i0 + k]; }
    }
    const tf = ispec({real: {data: re, shape: [1, 1, half, Fr, T]}, imag: {data: im, shape: [1, 1, half, Fr, T]}}, SEG);
    const Xt = outXt.data, Lt = outXt.dims[3], voc = new Float32Array(2 * SEG);
    for (let c = 0; c < 2; c++) for (let t = 0; t < SEG; t++) voc[c * SEG + t] = tf.data[c * SEG + t] + Xt[(3 * 2 + c) * Lt + t];
    return voc;
  }
  async function separate(left, right, onP, signal) {
    const len = left.length; let mean = 0, v = 0;
    for (let i = 0; i < len; i++) mean += (left[i] + right[i]) * 0.5; mean /= len;
    for (let i = 0; i < len; i++) { const d = (left[i] + right[i]) * 0.5 - mean; v += d * d; }
    const std = Math.sqrt(v / len) || 1, data = [new Float32Array(len), new Float32Array(len)];
    for (let i = 0; i < len; i++) { data[0][i] = (left[i] - mean) / std; data[1][i] = (right[i] - mean) / std; }
    const out = [new Float32Array(len), new Float32Array(len)], wsum = new Float32Array(len);
    const stride = Math.floor((1 - OVERLAP) * SEG), weight = new Float32Array(SEG), h = Math.floor(SEG / 2) + 1;
    for (let i = 0; i < SEG; i++) weight[i] = (i < h ? i + 1 : SEG - i) / h;
    const total = Math.ceil(len / stride); let n = 0;
    for (let offset = 0; offset < len; offset += stride) {
      if (signal?.aborted) throw new DOMException('cancelado', 'AbortError');
      const length = Math.min(len - offset, SEG), start = offset - Math.floor((SEG - length) / 2), mix = new Float32Array(2 * SEG);
      for (let c = 0; c < 2; c++) { const s0 = Math.max(0, start), s1 = Math.min(len, start + SEG); mix.set(data[c].subarray(s0, s1), c * SEG + (s0 - start)); }
      const inst = await inferChunk(mix), st = Math.floor((SEG - length) / 2);
      for (let c = 0; c < 2; c++) { const o = out[c], src = c * SEG + st; for (let t = 0; t < length; t++) o[offset + t] += weight[t] * inst[src + t]; }
      for (let t = 0; t < length; t++) wsum[offset + t] += weight[t];
      onP(++n / total); await yieldUI();
    }
    for (let c = 0; c < 2; c++) { const o = out[c]; for (let i = 0; i < len; i++) o[i] = o[i] / (wsum[i] || 1) * std + mean; }
    return {left: out[0], right: out[1]};
  }
  return {load, separate};
})();

// L, R a 44100 Hz. Devuelve [L, R] de la voz sola.
export async function separateVocals(L, R, onProgress, signal) {
  progress = onProgress || (() => {});
  if (!('DecompressionStream' in window)) throw new Error('Tu navegador es muy viejo para la IA. Actualízalo o usa el modo Rápido.');
  const model = await getModel(signal);
  const wasm = await getOrt(signal);
  progress('Preparando la IA…', 0, 'Unos segundos');
  const prov = await Demix.load(wasm, model, m => progress(m, null));
  const t0 = performance.now();
  progress('Separando la voz con IA…', 0, prov === 'webgpu' ? 'Usando la GPU' : 'Sin GPU: va lento');
  const r = await Demix.separate(L, R, f => {
    const el = (performance.now() - t0) / 1000, left = f > 0.04 ? el / f - el : null;
    progress(null, f, (prov === 'webgpu' ? 'Usando la GPU' : 'Sin GPU') + (left != null ? ` · faltan ~${left > 90 ? Math.round(left / 60) + ' min' : Math.round(left) + ' s'}` : ''));
  }, signal);
  return [r.left, r.right];
}
export async function hasCachedModel() { try { const c = await caches.open('amx-ia'); return !!(await c.match('/amx-ia/htdemucs.onnx')); } catch { return false; } }
