"""Voz do narrador no próprio computador (Qwen3-TTS).

POST /falar {"text": "..."} devolve PCM 16 bits, mono, 24 kHz, enviado enquanto é gerado.
GET  /estado devolve {"state": "carregando" | "pronta" | "falhou", ...}.
"""
import argparse
import json
import os
import re
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

HERE = Path(__file__).resolve().parent
REF_AUDIO = str(HERE / "cronista.flac")
REF_TEXT = (HERE / "cronista.txt").read_text(encoding="utf-8").strip()
RATE = 24000
LANGUAGE = "Portuguese"
MAX_CHARS = 280
# Um pouco abaixo do padrão (0.9): menos palavras trocadas, sem perder a entonação.
SAMPLING = dict(temperature=0.8, top_k=50, top_p=1.0)


def split_text(text: str) -> list[str]:
    """Blocos curtos de frases inteiras: textos longos demais fazem o modelo repetir ou pular palavras."""
    blocks: list[str] = []
    for paragraph in filter(None, (p.strip() for p in text.split("\n"))):
        current = ""
        for sentence in re.findall(r"[^.!?…]+(?:[.!?…]+[\"”»)]*|$)", paragraph):
            sentence = sentence.strip()
            if not re.search(r"\w", sentence):
                continue
            if current and len(current) + len(sentence) >= MAX_CHARS:
                blocks.append(current)
                current = ""
            current = f"{current} {sentence}".strip()
        if current:
            blocks.append(current)
    return blocks


def token_limit(text: str) -> int:
    """12,5 passos por segundo. O teto corta uma geração que não termina sozinha."""
    return 60 + int(len(text) * 2.5)


class GpuVoice:
    def __init__(self, torch, model_id: str):
        from faster_qwen3_tts import FasterQwen3TTS

        dtype = torch.bfloat16 if torch.cuda.is_bf16_supported() else torch.float16
        self.model = FasterQwen3TTS.from_pretrained(model_id, device="cuda", dtype=dtype)

    def speak(self, text: str):
        for audio, _rate, _timing in self.model.generate_voice_clone_streaming(
            text=text, language=LANGUAGE, ref_audio=REF_AUDIO, ref_text=REF_TEXT,
            chunk_size=8, max_new_tokens=token_limit(text), **SAMPLING,
        ):
            yield audio


class CpuVoice:
    """Só para testes: leva cerca de três vezes a duração da fala e entrega cada bloco inteiro."""

    def __init__(self, torch, model_id: str):
        from qwen_tts import Qwen3TTSModel

        self.model = Qwen3TTSModel.from_pretrained(model_id, device_map="cpu", dtype=torch.bfloat16)
        self.prompt = self.model.create_voice_clone_prompt(ref_audio=REF_AUDIO, ref_text=REF_TEXT)

    def speak(self, text: str):
        audio, _rate = self.model.generate_voice_clone(
            text=text, language=LANGUAGE, voice_clone_prompt=self.prompt,
            max_new_tokens=token_limit(text), **SAMPLING,
        )
        yield audio[0]


class Narrator:
    def __init__(self):
        self.state = "carregando"
        self.detail = ""
        self.lock = threading.Lock()

    def load(self, allow_cpu: bool) -> None:
        try:
            import torch

            self.torch = torch
            gpu = torch.cuda.is_available()
            if not gpu and not allow_cpu:
                raise RuntimeError("Nenhuma placa NVIDIA pronta para uso. Atualize o driver da placa e instale a voz de novo.")
            memory = torch.cuda.get_device_properties(0).total_memory / 1e9 if gpu else 0
            size = "1.7B" if memory >= 7.5 or not gpu else "0.6B"
            model_id = os.environ.get("VOZ_MODELO") or f"Qwen/Qwen3-TTS-12Hz-{size}-Base"
            self.voice = (GpuVoice if gpu else CpuVoice)(torch, model_id)
            # A primeira fala prepara a placa e é a mais lenta; melhor agora do que na primeira cena.
            if gpu:
                for _ in self.speak("A noite cai sobre a vila."):
                    pass
            self.detail = torch.cuda.get_device_name(0) if gpu else "CPU"
            self.state = "pronta"
            print(f"[Voz] Cronista das Sombras pronto ({self.detail}, {model_id}).", flush=True)
        except Exception as error:  # o servidor continua de pé para contar ao jogo o que houve
            self.detail = str(error)
            self.state = "falhou"
            print(f"[Voz] A voz local não iniciou: {error}", flush=True)

    def speak(self, text: str):
        """PCM de 16 bits. Uma cena por vez; fechar o gerador interrompe a fala."""
        import numpy as np

        with self.lock:
            started, first, samples = time.time(), None, 0
            # A mesma semente mantém o mesmo jeito de falar entre as cenas.
            self.torch.manual_seed(7)
            for i, block in enumerate(split_text(text)):
                if i:
                    samples += int(RATE * 0.35)
                    yield bytes(2 * int(RATE * 0.35))
                for audio in self.voice.speak(block):
                    first = first or time.time() - started
                    samples += len(audio)
                    yield (np.clip(np.asarray(audio, dtype="float32"), -1, 1) * 32767).astype("<i2").tobytes()
            if first:
                spent = time.time() - started
                print(f"[Voz] primeiro som {first:.1f}s · fala de {samples / RATE:.1f}s gerada em {spent:.1f}s", flush=True)


narrator = Narrator()


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *_args):
        pass

    def send_json(self, status: int, body: dict) -> None:
        data = json.dumps(body, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        if self.path != "/estado":
            return self.send_json(404, {"error": "não encontrado"})
        self.send_json(200, {"state": narrator.state, "detail": narrator.detail})

    def do_POST(self):
        size = int(self.headers.get("Content-Length") or 0)
        body = self.rfile.read(min(size, 100_000))
        # Exigir JSON impede que uma página qualquer aberta no navegador use a voz.
        if self.path != "/falar" or "application/json" not in (self.headers.get("Content-Type") or ""):
            return self.send_json(404, {"error": "não encontrado"})
        if narrator.state != "pronta":
            return self.send_json(503, {"error": narrator.state})
        try:
            text = str(json.loads(body)["text"])[:6000]
        except (ValueError, KeyError, TypeError):
            return self.send_json(400, {"error": "texto ausente"})
        self.close_connection = True
        self.send_response(200)
        self.send_header("Content-Type", "application/octet-stream")
        self.send_header("Transfer-Encoding", "chunked")
        self.send_header("Connection", "close")
        self.end_headers()
        speech = narrator.speak(text)
        try:
            for pcm in speech:
                self.wfile.write(b"%x\r\n" % len(pcm) + pcm + b"\r\n")
                self.wfile.flush()
            self.wfile.write(b"0\r\n\r\n")
        except OSError:
            pass  # o jogo cancelou a cena
        except Exception as error:  # sem o bloco final, o jogo percebe que a fala saiu incompleta
            print(f"[Voz] Fala interrompida: {error}", flush=True)
        finally:
            speech.close()


def exit_with_parent() -> None:
    """O jogo segura a entrada padrão aberta; quando ele fecha, a placa de vídeo é liberada."""
    sys.stdin.buffer.read()
    os._exit(0)


def main() -> None:
    for stream in (sys.stdout, sys.stderr):
        stream.reconfigure(encoding="utf-8", errors="replace")
    parser = argparse.ArgumentParser()
    parser.add_argument("--porta", type=int, default=3917)
    parser.add_argument("--testar", metavar="ARQUIVO.wav", help="baixa o modelo, grava uma fala de teste e sai")
    parser.add_argument("--cpu", action="store_true", default=os.environ.get("VOZ_CPU") == "1",
                        help="aceita rodar sem placa de vídeo (lento, só para testes)")
    parser.add_argument("--com-o-jogo", action="store_true", help="encerra junto com o jogo")
    args = parser.parse_args()

    if args.testar:
        import wave

        narrator.load(args.cpu)
        if narrator.state != "pronta":
            sys.exit(1)
        with wave.open(args.testar, "wb") as out:
            out.setnchannels(1)
            out.setsampwidth(2)
            out.setframerate(RATE)
            for pcm in narrator.speak("As tochas se apagam, uma a uma. No escuro, algo arrasta correntes na direção de vocês. O que vocês fazem?"):
                out.writeframes(pcm)
        return

    server = ThreadingHTTPServer(("127.0.0.1", args.porta), Handler)
    if args.com_o_jogo:
        threading.Thread(target=exit_with_parent, daemon=True).start()
    threading.Thread(target=narrator.load, args=(args.cpu,), daemon=True).start()
    server.serve_forever()


if __name__ == "__main__":
    main()
