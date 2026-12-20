FROM python@sha256:5e2bdb1b0d542d5039cffb8181c65930093949194a65c365dfb1b0fe13a4fa5b
WORKDIR /app
COPY vendor/*.whl /wheels/
RUN pip install --no-index --find-links=/wheels paho-mqtt==2.1.0
COPY model.py simulator.py profiles.json test_model.py ./
ENV PYTHONUNBUFFERED=1
CMD ["python", "simulator.py"]
