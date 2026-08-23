FROM python:3.12-slim

WORKDIR /app

COPY property-portal ./property-portal
COPY .env.example ./.env.example

EXPOSE 8000

CMD ["python3", "/app/property-portal/backend/app.py"]
