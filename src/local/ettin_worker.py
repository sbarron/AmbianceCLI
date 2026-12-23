"""One offline inference batch. Source and query arrive on stdin, never on argv."""

import hashlib
import json
import os
from pathlib import Path
import sys

# cross-encoder/ettin-reranker-32m-v1, b33e5ceb5110773ea9cf5e00c9bedc83a8c2afdd.
# The base encoder alone lacks the pooling and trained scoring head.
FILES = (
    "1_Pooling/config.json",
    "2_Dense/config.json",
    "2_Dense/model.safetensors",
    "3_LayerNorm/config.json",
    "3_LayerNorm/model.safetensors",
    "4_Dense/config.json",
    "4_Dense/model.safetensors",
    "config.json",
    "config_sentence_transformers.json",
    "model.safetensors",
    "modules.json",
    "tokenizer.json",
    "tokenizer_config.json",
)
FINGERPRINT = "cda4d96c06caab44f4039dd6dcc14153e443a57084ef11bfe605264e764a27b1"


def run():
    root = Path(os.environ["AMBIANCE_ETTIN_MODEL_DIR"])
    digest = hashlib.sha256()
    for name in FILES:
        with (root / name).open("rb") as f:
            digest.update(hashlib.file_digest(f, "sha256").digest())
    if digest.hexdigest() != FINGERPRINT:
        raise ValueError("Unexpected Ettin checkpoint or scoring head")
    request = json.load(sys.stdin)
    pairs = [(request["query"], text) for text in request["passages"]]
    if not 1 <= len(pairs) <= 40:
        raise ValueError("Invalid batch size")

    import numpy as np
    import torch
    from sentence_transformers import CrossEncoder

    torch.set_num_threads(min(4, os.cpu_count() or 1))
    model = CrossEncoder(
        str(root), device="cpu", local_files_only=True, trust_remote_code=False
    )
    probe = [
        ("What is the capital of France?", sentence)
        for sentence in ("The capital of France is Paris.", "There were ten dogs.")
    ]
    scores = model.predict(probe + pairs, batch_size=4, show_progress_bar=False)
    if not np.allclose(scores[:2], [11.310508, -4.344747], atol=0.1):
        raise ValueError("Ettin scoring self-check failed")
    print(json.dumps(scores[2:].tolist(), allow_nan=False))


if __name__ == "__main__":
    run()
