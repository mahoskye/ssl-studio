From: QA
To: Development
Subject: Notices for COLD-12

Hello,

we tried this on the test bench. A door that stays open over a weekend sends
the director a mail every half hour. That will be switched off within a week,
and then nobody reads them.

What we need:

- One notice when a unit goes out of range. While it stays out, no more.
- One notice when it is back in range, to the same people, and a row in the
  audit log for it: INFO, TEMP_BACK_IN_RANGE.
- The ELEVATED row stays as it is, one for every reading that is out of range.
  The auditors want to see all of them.

If it goes out again later, that is a new case.

Regards
QA
