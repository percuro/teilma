from datetime import date

from sqlalchemy import Date, String
from sqlalchemy.orm import Mapped, mapped_column

from app.db.database import Base


class FxRate(Base):
    """A reference rate of the European Central Bank: how much of a currency one euro is worth."""

    __tablename__ = "fx_rates"

    date: Mapped[date] = mapped_column(Date, primary_key=True)
    currency: Mapped[str] = mapped_column(String(3), primary_key=True)
    # Decimal text as published
    per_euro: Mapped[str] = mapped_column(String(24), nullable=False)
