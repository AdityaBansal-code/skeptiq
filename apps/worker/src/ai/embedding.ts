import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createReadStream } from "node:fs";
import { join } from "node:path";
import { AutoModel, BertTokenizer, FeatureExtractionPipeline } from "@huggingface/transformers";
import { logger } from "../logger.js";

const MODEL_ID = "Xenova/all-MiniLM-L6-v2";
const MODEL_REVISION = "751bff37182d3f1213fa05d7196b954e230abad9";
export const EMBEDDING_VERSION = "minilm-l6-v2-q8-751bff3-legacy-normalizer-v1-ort1.31.1";
const HASHES = {
  "tokenizer.json": "da0e79933b9ed51798a3ae27893d3c5fa4a201126cef75586296df9b4d2c62a0",
  "tokenizer_config.json": "9261e7d79b44c8195c1cada2b453e55b00aeb81e907a6664974b4d7776172ab3",
} as const;

let extractorPromise: Promise<FeatureExtractionPipeline> | null = null;
async function fetchPinnedJSON(file: keyof typeof HASHES, localDir?: string) {
  let bytes: Buffer;
  if (localDir) {
    bytes = await readFile(join(localDir,file));
  } else {
    const response = await fetch(`https://huggingface.co/${MODEL_ID}/resolve/${MODEL_REVISION}/${file}`,
      {signal:AbortSignal.timeout(30_000)});
    if (!response.ok || !response.body) throw new Error("Could not load pinned embedding tokenizer");
    const chunks: Uint8Array[] = [];
    let size = 0;
    const reader = response.body.getReader();
    try {
      for (;;) {
        const {done,value} = await reader.read();
        if (done) break;
        size += value.length;
        if (size > 2*1024*1024) throw new Error("Unexpected tokenizer artifact size");
        chunks.push(value);
      }
    } finally { await reader.cancel().catch(()=>{}); }
    bytes = Buffer.concat(chunks);
  }
  if(createHash("sha256").update(bytes).digest("hex") !== HASHES[file])
    throw new Error("Pinned tokenizer artifact hash did not match");
  return JSON.parse(bytes.toString("utf8"));
}

export async function createCompatibilityTokenizer(localDir?: string): Promise<BertTokenizer> {
  const [tokenizerJSON, tokenizerConfig] = await Promise.all([
    fetchPinnedJSON("tokenizer.json",localDir),fetchPinnedJSON("tokenizer_config.json",localDir),
  ]);
  // Xenova 2 stripped only U+0300..U+036F accents. Preserve that behavior
  // using supported normalizer configuration rather than retaining the old runtime.
  tokenizerJSON.normalizer = {
    type:"Sequence",
    normalizers:[
      {type:"BertNormalizer",clean_text:true,handle_chinese_chars:true,strip_accents:false,lowercase:true},
      {type:"NFD"},
      {type:"Replace",pattern:{Regex:"[\\u0300-\\u036f]"},content:""},
    ],
  };
  return new BertTokenizer(tokenizerJSON,tokenizerConfig);
}

async function assertLocalArtifact(path: string, expected: string): Promise<void> {
  const hash=createHash("sha256");
  for await(const chunk of createReadStream(path)) hash.update(chunk);
  if(hash.digest("hex")!==expected) throw new Error("Pinned embedding model artifact hash did not match");
}

async function createExtractor(): Promise<FeatureExtractionPipeline> {
  const localDir = process.env.SKEPTIQ_EMBEDDING_MODEL_DIR;
  if(localDir) await Promise.all([
    assertLocalArtifact(join(localDir,"config.json"),"7135149f7cffa1a573466c6e4d8423ed73b62fd2332c575bf738a0d033f70df7"),
    assertLocalArtifact(join(localDir,"onnx","model_quantized.onnx"),"afdb6f1a0e45b715d0bb9b11772f032c399babd23bfc31fed1c170afc848bdb1"),
  ]);
  const tokenizer = await createCompatibilityTokenizer(localDir);
  const model = await AutoModel.from_pretrained(localDir || MODEL_ID,{
    revision:MODEL_REVISION,device:"cpu",dtype:"q8",local_files_only:Boolean(localDir),
  });
  return new FeatureExtractionPipeline({task:"feature-extraction",model,tokenizer});
}

async function getExtractor(): Promise<FeatureExtractionPipeline> {
  if (!extractorPromise) {
    logger.info("loading pinned local embedding model (all-MiniLM-L6-v2 q8)...");
    extractorPromise = createExtractor().catch(err=>{extractorPromise=null;throw err;});
  }
  return extractorPromise;
}

export async function embedText(text: string): Promise<number[]> {
  const extractor = await getExtractor();
  const output = await extractor(text,{pooling:"mean",normalize:true});
  const vector = Array.from(output.data as Float32Array);
  const norm=Math.hypot(...vector);
  if(vector.length!==384 || !vector.every(Number.isFinite) || Math.abs(norm-1)>1e-3)
    throw new Error("Invalid embedding returned by pinned model");
  return vector;
}

export async function embedBatch(texts: string[]): Promise<number[][]> {
  const results:number[][]=[];
  for(const text of texts) results.push(await embedText(text));
  return results;
}
