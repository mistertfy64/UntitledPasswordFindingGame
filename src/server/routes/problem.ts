import express from "express";
import {
  Problem,
  ProblemCorrectAnswerInterface,
  ProblemInterface
} from "../models/Problem";
import markdownit from "markdown-it";
import mongoSanitize from "express-mongo-sanitize";
import {
  User,
  UserCorrectAnswerInterface,
  UserInterface,
  UserMethods
} from "../models/User";
import { log } from "../utilities/log";
import { Submission, SubmissionInterface } from "../models/Submission";
import { alreadySolved } from "../utilities/already-solved";
import { HydratedDocument } from "mongoose";

const md = markdownit().use(require("markdown-it-sub"));
const router = express.Router();

router.get("/problem", async (request: express.Request, response) => {
  response.redirect("/problemset");
});

router.get(
  "/problem/:problemID",
  async (request: express.Request, response) => {
    const sanitizedProblemID = mongoSanitize.sanitize(
      request.params.problemID as any
    );

    const solvedProblem = await alreadySolved(request, sanitizedProblemID);

    const problem = await Problem.findProblemWithProblemID(
      sanitizedProblemID,
      solvedProblem
    );

    if (!problem) {
      response.status(404).render("pages/404", {
        authentication: request.authentication
      });
      return;
    }

    if (
      problem.releaseDateAndTime != null &&
      problem.releaseDateAndTime > new Date() &&
      (!request.authentication.ok || !request.authentication.isAdministrator)
    ) {
      response.redirect("/problemset");
      return;
    }
    const name = problem.problemName;
    const statement = md.render(problem.problemStatement);
    const author = problem.author;

    const bypassed =
      problem.releaseDateAndTime != null &&
      problem.releaseDateAndTime > new Date() &&
      request.authentication.ok &&
      request.authentication.isAdministrator;

    problem.correctAnswers.sort(
      (a, b) => a.timestamp.getTime() - b.timestamp.getTime()
    );

    const correctPassword = problem.correctPassword ?? "";

    response.render("pages/problem", {
      problemName: name,
      problemAuthor: author?.username ?? "(unknown)",
      problemStatement: statement,
      authentication: request.authentication,
      correctAnswers: problem.correctAnswers,
      csrfToken: request.generatedCSRFToken,
      sessionID: request.sessionID,
      bypassed: bypassed,
      showCorrectPassword: solvedProblem,
      correctPassword: correctPassword,
      problemID: problem.problemID
    });
  }
);

router.post(
  "/problem/:problemID",
  async (request: express.Request, response) => {
    if (!request.authentication.ok) {
      response.redirect("/login");
      return;
    }

    const sent = request.body["password"];

    // Ignore answers that aren't `string`s
    if (typeof sent !== "string") {
      response.redirect(`/problem/${request.params.problemID}`);
      return;
    }

    // Ignore empty answers or answers with more than 64 characters
    if (!sent || sent.length > 64) {
      response.redirect(`/problem/${request.params.problemID}`);
      return;
    }

    const answer = sent.trim();

    const problemID = request.params.problemID;

    const problem = await Problem.findOne({
      problemID: problemID
    });

    if (!problem) {
      response.status(404).render("pages/404", {
        authentication: request.authentication
      });
      return;
    }

    if (
      problem.releaseDateAndTime != null &&
      problem.releaseDateAndTime > new Date()
    ) {
      response.redirect("/problemset");
      return;
    }

    const username = request.authentication.username;
    const user = await User.findOne({ username: username });

    if (!user) {
      response.redirect("/login");
      return;
    }

    const timestamp = new Date();

    // create submission object
    const submission = createSubmissionObject(problem, answer, user, timestamp);

    const correctness = getAnswerCorrectness(answer, problem);

    if (correctness === "correct answer") {
      await handleCorrectAnswer(submission, user, problemID);
      log.info(`[AC] ${username} answered ${answer} to problem ${problemID}.`);
      response.render("pages/correct-answer", {
        answer: answer,
        number: problem.problemNumber,
        problemID: problemID,
        authentication: request.authentication,
        csrfToken: request.generatedCSRFToken,
        sessionID: request.sessionID
      });
    } else if (correctness === "partially correct answer") {
      await handlePartiallyCorrectAnswer(submission);
      log.info(`[PA] ${username} answered ${answer} to problem ${problemID}.`);

      // woah!
      const message = problem.partiallyCorrectPasswords.find((e) => e.password === answer)?.message ?? "";

      response.render("pages/partially-correct-answer", {
        answer: answer,
        number: problem.problemNumber,
        problemID: request.params.problemID,
        authentication: request.authentication,
        csrfToken: request.generatedCSRFToken,
        sessionID: request.sessionID,
        message: message
      });
      return;
    } else {
      await handleWrongAnswer(submission);
      log.info(`[WA] ${username} answered ${answer} to problem ${problemID}.`);
      response.render("pages/wrong-answer", {
        answer: answer,
        number: problem.problemNumber,
        problemID: request.params.problemID,
        authentication: request.authentication,
        csrfToken: request.generatedCSRFToken,
        sessionID: request.sessionID
      });
      return;
    }
  }
);

router.post(
  "/problem/:problemID/guest-submission",
  async (request: express.Request, response) => {
    const sent = request.body["password"];

    // Ignore answers that aren't `string`s
    if (typeof sent !== "string") {
      response.redirect(`/problem/${request.params.problemID}`);
      return;
    }

    // Ignore empty answers or answers with more than 64 characters
    if (!sent || sent.length > 64) {
      response.redirect(`/problem/${request.params.problemID}`);
      return;
    }

    const answer = sent.trim();

    const problemID = request.params.problemID;

    const problem = await Problem.findOne({
      problemID: problemID
    });

    if (!problem) {
      response.status(404).render("pages/404", {
        authentication: request.authentication
      });
      return;
    }

    const isInActiveContest = await problem.isInActiveContest();
    if (isInActiveContest) {
      log.info(`Ignored guest answer to problem in an active contest.`);
      response.redirect(`/problem/${request.params.problemID}`);
      return;
    }

    if (
      problem.releaseDateAndTime != null &&
      problem.releaseDateAndTime > new Date()
    ) {
      response.redirect("/problemset");
      return;
    }

    const correctness = getAnswerCorrectness(answer, problem);

    if (correctness === "correct answer") {
      log.info(`[AC] A guest answered ${answer} to problem ${problemID}.`);
      response.render("pages/correct-answer", {
        answer: answer,
        number: problem.problemNumber,
        problemID: problemID,
        authentication: request.authentication,
        csrfToken: request.generatedCSRFToken,
        sessionID: request.sessionID,
      });
      return;
    } else if (correctness === "partially correct answer") {
      log.info(`[PA] A guest answered ${answer} to problem ${problemID}.`);

      // woah!
      const message = problem.partiallyCorrectPasswords.find((e) => e.password === answer)?.message ?? "";

      response.render("pages/partially-correct-answer", {
        answer: answer,
        number: problem.problemNumber,
        problemID: request.params.problemID,
        authentication: request.authentication,
        csrfToken: request.generatedCSRFToken,
        sessionID: request.sessionID,
        message: message
      });
      return;
    } else {
      log.info(`[WA] A guest answered ${answer} to problem ${problemID}.`);
      response.render("pages/wrong-answer", {
        answer: answer,
        number: problem.problemNumber,
        problemID: request.params.problemID,
        authentication: request.authentication,
        csrfToken: request.generatedCSRFToken,
        sessionID: request.sessionID
      });
      return;
    }
  }
);

function createSubmissionObject(
  problem: HydratedDocument<ProblemInterface>,
  answer: string,
  user: HydratedDocument<UserInterface>,
  timestamp: Date
) {
  const submission = new Submission();

  submission.problem = problem._id;
  submission.user = user._id;
  submission.answer = answer;
  submission.timestamp = timestamp;
  submission.verdict = getAnswerCorrectness(answer, problem);

  return submission;
}

async function handleWrongAnswer(
  submission: HydratedDocument<SubmissionInterface>
) {
  // add submission
  submission.verdict = "wrong answer";
  try {
    await submission.save();
  } catch (error: unknown) {
    log.error("Unable to save submission.");
    if (error instanceof Error) {
      log.error(error.stack);
    } else {
      log.error(error);
    }
  }
  return;
}

async function handlePartiallyCorrectAnswer(
  submission: HydratedDocument<SubmissionInterface>
) {
  // add submission
  submission.verdict = "partially correct answer";
  try {
    await submission.save();
  } catch (error: unknown) {
    log.error("Unable to save submission.");
    if (error instanceof Error) {
      log.error(error.stack);
    } else {
      log.error(error);
    }
  }
  return;
}

async function handleCorrectAnswer(
  submission: HydratedDocument<SubmissionInterface>,
  user: HydratedDocument<UserInterface, UserMethods>,
  problemID: string
) {
  const problem = await Problem.findOne({ problemID: problemID });
  const isoTimestamp = submission.timestamp.toISOString();

  if (!user) {
    log.error("Unable to find user when handling correct answer.");
    return;
  }

  if (!problem) {
    log.error("Unable to find problem when handling correct answer.");
    return;
  }

  // user must not have solved problem before
  const userSolvedProblem = user.correctAnswers.some(
    (e: UserCorrectAnswerInterface) => e.problem.equals(problem._id)
  );
  const problemHasUserAsSolved = problem.correctAnswers.some(
    (e: ProblemCorrectAnswerInterface) => e.user.equals(user._id)
  );

  if (!userSolvedProblem && !problemHasUserAsSolved) {
    await user.addCorrectAnswer(problem._id, submission.timestamp);
    await problem.addCorrectAnswer(user._id, submission.timestamp);

    log.info(
      `${user.username} solved problem with ID ${problem.problemID} on ${isoTimestamp}.`
    );
  }

  try {
    await submission.save();
  } catch (error: unknown) {
    log.error("Unable to save submission.");
    if (error instanceof Error) {
      log.error(error.stack);
    } else {
      log.error(error);
    }
  }
}

function getAnswerCorrectness(
  answer: string,
  problem: HydratedDocument<ProblemInterface>
) {
  if (problem.correctPassword === answer) {
    return "correct answer";
  }

  const partiallyCorrectAnswers = problem.partiallyCorrectPasswords.map(
    (entry) => entry.password
  );
  if (partiallyCorrectAnswers.includes(answer)) {
    return "partially correct answer";
  }

  return "wrong answer";
}

export { router };
