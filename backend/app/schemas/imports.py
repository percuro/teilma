import datetime as dt
from typing import Annotated, Literal

from pydantic import BaseModel, Field, model_validator

from app.schemas.entries import MAX_PEOPLE, Category, Title, Total
from app.schemas.group import GroupCurrency
from app.services.money import MAX_TOTAL

MAX_ENTRIES = 2000


class ImportPerson(BaseModel):
    """Somebody in the file: a member of the group, or somebody new without an account."""

    user_id: int | None = None
    name: str | None = Field(default=None, min_length=1, max_length=80)

    @model_validator(mode="after")
    def one_of_them(self):
        if (self.user_id is None) == (self.name is None):
            raise ValueError("either user_id or name")
        return self


# Position in ImportWrite.people and cents: short, because a file has thousands of them
Part = tuple[Annotated[int, Field(ge=0, lt=MAX_PEOPLE)], Total]


class ImportEntry(BaseModel):
    kind: Literal["expense", "payment"]
    date: dt.date
    # Of an expense; a payment has none
    title: Title | None = None
    category: Category = "other"
    # A payment has one of each: who gave, and who got it
    payers: list[Part] = Field(min_length=1, max_length=MAX_PEOPLE)
    shares: list[Part] = Field(min_length=1, max_length=MAX_PEOPLE)

    @model_validator(mode="after")
    def consistent(self):
        for people in (self.payers, self.shares):
            if len({person for person, _ in people}) != len(people):
                raise ValueError("everyone at most once")
        paid = sum(cents for _, cents in self.payers)
        if paid != sum(cents for _, cents in self.shares):
            raise ValueError("payers and shares do not add up")
        if paid > MAX_TOTAL:
            raise ValueError("too much for one entry")
        if self.kind == "expense" and self.title is None:
            raise ValueError("an expense needs a title")
        if self.kind == "payment" and (
            len(self.payers) != 1 or len(self.shares) != 1 or self.payers[0][0] == self.shares[0][0]
        ):
            raise ValueError("a payment is from one person to another")
        return self


class ImportWrite(BaseModel):
    source: Literal["Splitwise"]
    # Becomes the group's; everything in the file is in it
    currency: GroupCurrency
    people: list[ImportPerson] = Field(min_length=1, max_length=MAX_PEOPLE)
    entries: list[ImportEntry] = Field(min_length=1, max_length=MAX_ENTRIES)

    @model_validator(mode="after")
    def everybody_known(self):
        last = len(self.people)
        if any(person >= last for entry in self.entries for person, _ in [*entry.payers, *entry.shares]):
            raise ValueError("an entry names somebody who is not in people")
        members = [person.user_id for person in self.people if person.user_id is not None]
        if len(set(members)) != len(members):
            raise ValueError("everyone at most once")
        return self


class Imported(BaseModel):
    entries: int
    # Added to the group without an account
    people: int
