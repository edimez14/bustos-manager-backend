"""Local Argos/OPUS-MT inference. Draft text only travels over stdin/stdout."""
import json
import sys
import re
from pathlib import Path
import ctranslate2

root = Path(__file__).resolve().parent.parent / "var" / "translation"
source = sys.argv[1]
if source == "es":
    from subword_nmt.apply_bpe import BPE
    from sacremoses import MosesTokenizer, MosesDetokenizer
    folder = root / "translate-es_en-1_9"
    with open(folder / "bpe.model", encoding="utf-8") as stream:
        bpe = BPE(stream)
    tokenizer = MosesTokenizer(lang="es")
    detokenizer = MosesDetokenizer(lang="en")
    def encode(text):
        return bpe.process_line(tokenizer.tokenize(text, return_str=True)).split()
    def decode(tokens):
        return detokenizer.detokenize(" ".join(tokens).replace("@@ ", "").split())
elif source == "en":
    import sentencepiece
    folder = root / "en_es"
    sp = sentencepiece.SentencePieceProcessor(model_file=str(folder / "sentencepiece.model"))
    def encode(text):
        return sp.encode(text, out_type=str)
    def decode(tokens):
        return sp.decode(tokens)
else:
    raise ValueError("Invalid source language")

engine = ctranslate2.Translator(str(folder / "model"), device="cpu", compute_type="int8", intra_threads=3)
batch = []
owners = []
texts = json.load(sys.stdin)
for i, text in enumerate(texts):
    for sentence in re.split(r"(?<=[.!?])\s+|\n+", text.strip()):
        tokens = encode(sentence)
        for j in range(0, len(tokens), 220):
            batch.append(tokens[j:j+220])
            owners.append(i)
results = [[] for _ in texts]
for i, result in zip(owners, engine.translate_batch(batch, beam_size=3, max_batch_size=12, max_decoding_length=480)):
    results[i].append(decode(result.hypotheses[0]).strip())
json.dump([" ".join(parts) for parts in results], sys.stdout, ensure_ascii=False)
