"""CR-028 / T-048: stable AWS Lambda handler entrypoint."""

from app.lambda_runtime import handler

__all__ = ["handler"]
