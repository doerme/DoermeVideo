# Build from the isolated runtime directory created by npm run bundle:nas.
FROM node:24-bookworm-slim AS builder
RUN test "$(dpkg --print-architecture)" = arm64 && \
    apt-get -o Acquire::Retries=3 update && \
    apt-get -o Acquire::Retries=3 install -y --no-install-recommends build-essential cmake
WORKDIR /src
COPY whisper-v1.8.2.tar.gz .
RUN echo 'bcee25589bb8052d9e155369f6759a05729a2022d2a8085c1aa4345108523077  whisper-v1.8.2.tar.gz' | sha256sum -c - && \
    tar -xzf whisper-v1.8.2.tar.gz --strip-components=1 && \
    cmake -S . -B build -DCMAKE_BUILD_TYPE=Release -DBUILD_SHARED_LIBS=OFF \
      -DGGML_NATIVE=OFF -DGGML_OPENMP=OFF -DWHISPER_BUILD_TESTS=OFF \
      -DWHISPER_BUILD_SERVER=OFF -DWHISPER_BUILD_EXAMPLES=ON && \
    cmake --build build --target whisper-cli -j 2 && strip build/bin/whisper-cli

FROM node:24-bookworm-slim
RUN apt-get -o Acquire::Retries=3 update && \
    apt-get -o Acquire::Retries=3 install -y --no-install-recommends ffmpeg fonts-noto-cjk fontconfig && \
    rm -rf /var/lib/apt/lists/* && fc-cache -f
COPY --from=builder /src/build/bin/whisper-cli /usr/local/bin/
WORKDIR /opt/subtitles
COPY ggml-base-q5_1.bin ggml-silero-v5.1.2.bin ./
ENV DRAMA_MODEL=/opt/subtitles/ggml-base-q5_1.bin \
    DRAMA_VAD_MODEL=/opt/subtitles/ggml-silero-v5.1.2.bin
RUN echo '422f1ae452ade6f30a004d7e5c6a43195e4433bc370bf23fac9cc591f01a8898  ggml-base-q5_1.bin' | sha256sum -c - && \
    echo '29940d98d42b91fbd05ce489f3ecf7c72f0a42f027e4875919a28fb4c04ea2cf  ggml-silero-v5.1.2.bin' | sha256sum -c - && \
    fc-match 'Noto Sans CJK SC' | grep -q 'Noto Sans CJK SC' && \
    ffmpeg -v error -f lavfi -i 'sine=frequency=440:duration=2' -ar 16000 -ac 1 check.wav && \
    whisper-cli -ng -m "$DRAMA_MODEL" --vad --vad-model "$DRAMA_VAD_MODEL" -l zh -f check.wav -oj -of check && \
    node -e "if(!Array.isArray(require('./check.json').transcription)) process.exit(1)" && \
    printf '1\n00:00:00,000 --> 00:00:01,000\n中文字幕\n' > check.srt && \
    ffmpeg -v error -f lavfi -i color=s=320x180:r=30 -i check.wav -t 1 -vf "subtitles=check.srt:force_style='FontName=Noto Sans CJK SC'" -c:v libx264 -c:a aac check.mp4 && \
    ffprobe -v error -show_streams check.mp4 | grep -q 'codec_name=h264' && \
    rm check.wav check.json check.mp4 check.srt
WORKDIR /studio/app
CMD ["node","server.js"]
