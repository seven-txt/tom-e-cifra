// Ouvido do app: roda o modelo Basic Pitch (Spotify, Apache-2.0) dentro do aparelho.
// Devolve, para cada quadro de ~11,6 ms, a chance de cada uma das 88 teclas estar soando / começando.
import * as tf from '@tensorflow/tfjs-core';
import { loadGraphModel } from '@tensorflow/tfjs-converter';
import '@tensorflow/tfjs-backend-webgl';
import '@tensorflow/tfjs-backend-cpu';
import modelo from '@spotify/basic-pitch/model/model.json';
import pesos from '@spotify/basic-pitch/model/group1-shard1of1.bin';

export const SR = 22050;
const HOP = 256, JANELA = SR * 2 - HOP, BORDA = 15, PASSO = JANELA - 2 * BORDA * HOP, UTEIS = 142;
let carregado = null;

async function carregar() {
  try { await tf.setBackend('webgl'); await tf.ready(); } catch (e) { await tf.setBackend('cpu'); await tf.ready(); }
  if (tf.getBackend() !== 'webgl') { await tf.setBackend('cpu'); await tf.ready(); }
  const buf = pesos.buffer.slice(pesos.byteOffset, pesos.byteOffset + pesos.byteLength);
  return loadGraphModel(tf.io.fromMemory({
    modelTopology: modelo.modelTopology,
    weightSpecs: modelo.weightsManifest.flatMap(g => g.weights),
    weightData: buf, format: modelo.format, generatedBy: modelo.generatedBy, convertedBy: modelo.convertedBy,
  }));
}

/** x: Float32Array mono em 22050 Hz. avanco(0..1) pode devolver false para cancelar. */
export async function ouvir(x, avanco) {
  const m = await (carregado ||= carregar().catch(e => { carregado = null; throw e; }));
  const janelas = Math.ceil((x.length + BORDA * HOP) / PASSO), n = janelas * UTEIS;
  const soando = new Float32Array(n * 88), inicio = new Float32Array(n * 88), tempo = new Float32Array(n + 1);
  for (let w = 0; w < janelas; w++) {
    if (avanco && avanco(w / janelas) === false) return null;
    const jan = new Float32Array(JANELA), de = w * PASSO - BORDA * HOP;
    for (let i = Math.max(0, -de); i < JANELA && de + i < x.length; i++) jan[i] = x[de + i];
    const saida = tf.tidy(() => {
      const r = m.execute(tf.tensor(jan, [1, JANELA, 1]), ['Identity_1', 'Identity_2']);
      return tf.concat([r[0], r[1]], 2);
    });
    const d = await saida.data(); saida.dispose();
    for (let j = 0; j < UTEIS; j++) {
      const o = (j + BORDA) * 176, q = w * UTEIS + j;
      tempo[q] = (w * PASSO + j * HOP) / SR;
      soando.set(d.subarray(o, o + 88), q * 88); inicio.set(d.subarray(o + 88, o + 176), q * 88);
    }
    await new Promise(r => setTimeout(r));
  }
  tempo[n] = tempo[n - 1] + HOP / SR;
  return { n, soando, inicio, tempo, motor: tf.getBackend() };
}
