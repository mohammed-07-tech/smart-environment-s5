FROM python@sha256:5e2bdb1b0d542d5039cffb8181c65930093949194a65c365dfb1b0fe13a4fa5b
WORKDIR /app
COPY vendor /wheels
COPY --from=mqtt_wheels / /wheels/
COPY --from=gateway_source /router.py /app/gateway_router.py
RUN pip install --no-index --find-links=/wheels fastapi==0.115.12 uvicorn==0.34.2 psycopg-binary==3.2.9 psycopg==3.2.9 paho-mqtt==2.1.0
COPY *.py ./
COPY migrations ./migrations
ENV PYTHONUNBUFFERED=1
CMD ["uvicorn", "api:app", "--host", "0.0.0.0", "--port", "8000", "--no-access-log"]
