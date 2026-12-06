FROM node:24-alpine AS frontend
WORKDIR /frontend
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci
COPY frontend/ ./
RUN npm run build

FROM nginx:stable-alpine AS web
COPY --from=frontend /frontend/dist /usr/share/nginx/html
COPY deploy/nginx.conf /etc/nginx/nginx.conf
COPY deploy/site.conf.template /etc/nginx/templates/site.conf.template
COPY deploy/proxy.conf /etc/nginx/pcm-proxy.conf
COPY --chmod=755 deploy/entrypoint.sh /pcm-entrypoint.sh
USER nginx
EXPOSE 8080 8443
ENTRYPOINT ["/pcm-entrypoint.sh"]

FROM python:3.13-slim AS backend
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY app ./app
COPY alembic.ini .
COPY migrations ./migrations
COPY --from=frontend /frontend/dist ./frontend/dist
RUN useradd --create-home pim && mkdir -p .runtime/images && chown -R pim:pim /app
USER pim
EXPOSE 8000
CMD ["sh", "-c", "python -m alembic upgrade head && python -m uvicorn app.main:app --host 0.0.0.0 --port 8000 --workers 1 --proxy-headers --forwarded-allow-ips '*'"]
