FROM node:24-bookworm-slim

RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates curl unzip libfontconfig1 libfreetype6 \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Download official Godot 4.7.2-stable Linux headless binary
RUN curl -fsSL -o godot.zip "https://github.com/godotengine/godot/releases/download/4.7.2-stable/Godot_v4.7.2-stable_linux.x86_64.zip" \
    && unzip -q godot.zip \
    && mv Godot_v4.7.2-stable_linux.x86_64 /usr/local/bin/godot \
    && chmod +x /usr/local/bin/godot \
    && rm -f godot.zip

# Copy the split PCK parts from the repo root and reassemble into TEA-Online.pck
COPY TEA-Online.pck.part* /app/
RUN gzip -dc /app/TEA-Online.pck.part0 /app/TEA-Online.pck.part1 /app/TEA-Online.pck.part2 /app/TEA-Online.pck.part3 > /app/TEA-Online.pck \
    && rm -f /app/TEA-Online.pck.part*

ENV PORT=10000
EXPOSE 10000

COPY server/gateway.cjs /app/gateway.cjs

CMD ["node", "/app/gateway.cjs"]
