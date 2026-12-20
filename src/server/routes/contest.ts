import express from "express";
import mongoSanitize from "express-mongo-sanitize";

import { Contest, PopulatedContestInterface } from "../models/Contest";
import { Problem, ProblemInterface } from "../models/Problem";
import { PopulatedSubmissionInterface, Submission } from "../models/Submission";
import { UserInterface } from "../models/User";

const router = express.Router();

type LeaderboardsScore = {
  totalScore: number;
  username: string;
  detailed: { [key: string]: TotalScoreInterface };
};

type TotalScoreInterface = {
  score: number;
  wrongAnswers: number;
  timeTaken: number;
  solved: boolean;
  partiallyCorrectAnswers: number;
};

interface ExtendedPopulatedContestInterface extends PopulatedContestInterface {
  scores: Array<LeaderboardsScore>;
  contestProblems: Array<ProblemInterface>;
}

router.get("/contests", async (request: express.Request, response) => {
  const contest = await Contest.find({});
  response.render("pages/contests", {
    authentication: request.authentication,
    csrfToken: request.generatedCSRFToken,
    sessionID: request.sessionID,
    contests: contest
  });
});

router.get(
  "/contests/:contestID",
  async (request: express.Request, response) => {
    const sanitizedContestID = mongoSanitize.sanitize(
      request.params.contestID as any
    );

    const contestRegex = /^[A-Za-z0-9_\-]{3,64}$/;

    if (!contestRegex.test(sanitizedContestID)) {
      response.redirect("/contests");
      return;
    }

    const contest = (await Contest.findOne({
      contestID: sanitizedContestID
    }).populate({
      path: "problems.problem"
    })) as unknown as ExtendedPopulatedContestInterface;

    if (!contest) {
      response.redirect("/contests");
      return;
    }

    if (contest.startDateAndTime <= new Date()) {
      // contest has already started, get data as well
      contest.scores = await getContestScores(contest);
      const problemIDs = contest.problems.map((entry) => entry.problem._id);
      contest.contestProblems = await Problem.find({
        _id: { $in: problemIDs }
      }).lean();
    }

    response.render("pages/contest-status", {
      authentication: request.authentication,
      csrfToken: request.generatedCSRFToken,
      sessionID: request.sessionID,
      contestData: contest
    });
  }
);

async function getContestScores(contest: ExtendedPopulatedContestInterface) {
  const submissions = await getContestSubmissions(contest);
  const scores = formatScores(submissions, contest);
  return scores;
}

/**
 * Gets all submissions to contest problems within time period.
 * @param contest
 */
async function getContestSubmissions(
  contest: ExtendedPopulatedContestInterface
) {
  const problems = contest.problems.map((entry) => entry.problem._id);
  const submissions = await Submission.find({
    $and: [
      { problem: { $in: problems } },
      {
        timestamp: {
          $gte: contest.startDateAndTime,
          $lte: contest.endDateAndTime
        }
      }
    ]
  }).populate<{ user: UserInterface; problem: ProblemInterface }>([
    {
      path: "user",
      select: "username"
    },
    { path: "problem", select: "problemID" }
  ]);
  return submissions;
}

function formatScores(
  submissions: Array<PopulatedSubmissionInterface>,
  contest: ExtendedPopulatedContestInterface
) {
  const scores: { [key: string]: { [key: string]: TotalScoreInterface } } = {};
  const penalties: {
    [key: string]: {
      [key: string]: {
        solved: boolean;
        timeTaken: number;
        wrongAnswers: number;
        // TODO: Why is partially correct considered a penalty? idk
        partiallyCorrectAnswers: number;
      };
    };
  } = {};
  submissions.sort((a, b) => a.timestamp.getTime() - b.timestamp.getTime());

  // calculate initial penalties
  for (const submission of submissions) {
    // add keys to new users
    if (!penalties[submission.user.username]) {
      penalties[submission.user.username] = {};
    }

    if (!penalties[submission.user.username][submission.problem.problemID]) {
      penalties[submission.user.username][submission.problem.problemID] = {
        solved: false,
        wrongAnswers: 0,
        timeTaken: 0,
        partiallyCorrectAnswers: 0
      };
    }

    // skip users who already found solutions
    if (
      penalties[submission.user.username][submission.problem.problemID].solved
    ) {
      continue;
    }

    if (submission.verdict === "correct answer") {
      penalties[submission.user.username][submission.problem.problemID].solved =
        true;
      penalties[submission.user.username][
        submission.problem.problemID
      ].timeTaken =
        submission.timestamp.getTime() - contest.startDateAndTime.getTime();
    } else if (submission.verdict === "partially correct answer"){
      penalties[submission.user.username][submission.problem.problemID]
        .partiallyCorrectAnswers++;
    } else if (submission.verdict === "wrong answer") {
      penalties[submission.user.username][submission.problem.problemID]
        .wrongAnswers++;
    }
  }

  // calculate final scores
  for (const username of Object.keys(penalties)) {
    // add keys again
    if (!scores[username]) {
      scores[username] = {};
    }

    for (const problem of contest.problems) {
      if (!scores[username][problem.problem.problemID]) {
        scores[username][problem.problem.problemID] = {
          solved: false,
          wrongAnswers: 0,
          timeTaken: 0,
          score: 0,
          partiallyCorrectAnswers: 0,
        };
      }

      const penalty = penalties[username][problem.problem.problemID];

      // in case user hasn't attempted problem, assume everything is 0.
      if (!penalty) {
        scores[username][problem.problem.problemID] = {
          score: 0,
          wrongAnswers: 0,
          timeTaken: 0,
          solved: false,
          partiallyCorrectAnswers: 0,
        };
        continue;
      }

      // get problem scoring
      const maximumPoints = problem.maximumPoints;
      const minimumPoints =
        problem.minimumPoints ?? contest.rules.minimumPointsPerProblem ?? 0;
      const interval =
        problem.pointsLostPer.interval ??
        contest.rules.pointsLostPer.interval ??
        Infinity;
      const intervalAmount =
        problem.pointsLostPer.intervalAmount ??
        contest.rules.pointsLostPer.intervalAmount ??
        0;
      const wrongAnswers =
        problem.pointsLostPer.wrongAnswers ??
        contest.rules.pointsLostPer.wrongAnswers ??
        Infinity;
      const wrongAnswersAmount =
        problem.pointsLostPer.wrongAnswersAmount ??
        contest.rules.pointsLostPer.wrongAnswersAmount ??
        0;

      const rawLostFromTime =
        Math.floor(penalty.timeTaken / interval) * intervalAmount;
      const rawLostFromWrongAnswers =
        Math.floor(penalty.wrongAnswers / wrongAnswers) * wrongAnswersAmount;

      const lostFromTime = isNaN(rawLostFromTime)
        ? 0
        : Math.round(rawLostFromTime);
      const lostFromWrongAnswers = isNaN(rawLostFromWrongAnswers)
        ? 0
        : Math.round(rawLostFromWrongAnswers);

      const score = penalty.solved
        ? Math.max(
            minimumPoints,
            maximumPoints - lostFromTime - lostFromWrongAnswers
          )
        : 0;

      scores[username][problem.problem.problemID] = {
        score: score,
        wrongAnswers: penalty.wrongAnswers,
        timeTaken: penalty.timeTaken,
        solved: penalty.solved,
        partiallyCorrectAnswers: penalty.partiallyCorrectAnswers
      };
    }
  }

  const finalScores: Array<LeaderboardsScore> = [];
  for (const username in scores) {
    let total = 0;
    for (const problem in scores[username]) {
      total += scores[username][problem].score;
    }
    finalScores.push({
      username: username,
      totalScore: total,
      detailed: scores[username]
    });
  }
  finalScores.sort((a, b) => b.totalScore - a.totalScore);
  return finalScores;
}

export { router };
