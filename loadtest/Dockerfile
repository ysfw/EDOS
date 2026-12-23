FROM python:3.11-slim

WORKDIR /app

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY simulation_config.json alexandria_streets.json sim_config.py street_router.py operator_simulator.py citizen_simulator.py ./

ENV PYTHONUNBUFFERED=1

ENTRYPOINT ["python", "operator_simulator.py"]
