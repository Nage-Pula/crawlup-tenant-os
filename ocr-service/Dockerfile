FROM python:3.11-slim
ENV PYTHONUNBUFFERED=1 PIP_NO_CACHE_DIR=1
RUN apt-get update && apt-get install -y --no-install-recommends libgl1 libglib2.0-0 tesseract-ocr && rm -rf /var/lib/apt/lists/*
WORKDIR /srv/ocr
COPY requirements.txt .
RUN pip install -r requirements.txt
COPY app ./app
# Bound to the loopback of the host (or a private network). Never publish this port.
EXPOSE 8001
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8001", "--workers", "1"]
