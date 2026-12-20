import { Model, Schema, model, Types } from "mongoose";
import { UserInterface } from "./User";
import { Contest } from "./Contest";

interface ProblemCorrectAnswerInterface {
  user: Types.ObjectId;
  timestamp: Date;
}

interface PopulatedProblemCorrectAnswerInterface {
  user: Pick<UserInterface, "username"> | null;
  timestamp: Date;
}

interface ProblemPartialPasswordInterface {
  password: string;
  message: string;
}

type PopulatedProblemInterface = Omit<
  ProblemInterface,
  "author" | "correctAnswers"
> & {
  author: Pick<UserInterface, "username"> | null;
  correctAnswers: Array<PopulatedProblemCorrectAnswerInterface>;
};

interface ProblemInterface {
  problemName: string;
  problemStatement: string;
  problemID: string;
  correctPassword: string;
  problemNumber: number;
  correctAnswers: Array<ProblemCorrectAnswerInterface>;
  creationDateAndTime: Date;
  releaseDateAndTime: Date;
  hidden: boolean;
  author: Types.ObjectId;
  difficulty?: number;
  categories?: Array<string>;
  partiallyCorrectPasswords: Array<ProblemPartialPasswordInterface>;
}

interface ProblemMethods {
  addCorrectAnswer(user: Types.ObjectId, timestamp: Date): Promise<void>;
  isInActiveContest(): Promise<boolean>;
}

interface ProblemModel extends Model<
  ProblemInterface,
  ProblemModel,
  ProblemMethods
> {
  findProblemWithProblemID(
    problemID: string,
    solvedProblem?: boolean
  ): Promise<PopulatedProblemInterface>;
  getVisibleProblems(): Promise<Array<ProblemInterface>>;
}

const problemSchema = new Schema<ProblemInterface>({
  problemName: String,
  problemStatement: String,
  problemID: String,
  correctPassword: String,
  problemNumber: Number,
  correctAnswers: [
    new Schema<ProblemCorrectAnswerInterface>(
      {
        user: {
          type: Schema.Types.ObjectId,
          ref: "User",
          required: true
        },
        timestamp: { type: Date, required: true }
      },
      { _id: false }
    )
  ],
  creationDateAndTime: Date,
  releaseDateAndTime: Date,
  hidden: Boolean,
  author: {
    type: Schema.Types.ObjectId,
    ref: "User",
    required: true
  },
  difficulty: Number,
  categories: { type: [String], default: [] },
  partiallyCorrectPasswords: Array<ProblemPartialPasswordInterface>
});

problemSchema.virtual("submissions", {
  ref: "Submission",
  localField: "_id",
  foreignField: "problem"
});

problemSchema.static(
  "findProblemWithProblemID",
  async function (problemID: string, showCorrectPassword?: boolean) {
    if (showCorrectPassword) {
      return await this.findOne({ problemID: problemID })
        .populate([
          { path: "author", select: "username" },
          { path: "correctAnswers.user", select: "username" }
        ])
        .lean();
    } else {
      return await this.findOne({ problemID: problemID })
        .select({
          "correctPassword": 0,
          "partiallyCorrectPasswords": 0,
        })
        .populate([
          { path: "author", select: "username" },
          { path: "correctAnswers.user", select: "username" }
        ])
        .lean();
    }
  }
);

problemSchema.static("getVisibleProblems", async function (problemID: string) {
  const currentTime = Date.now();
  return await this.find({
    $and: [
      { $nor: [{ hidden: true }] },
      {
        $or: [
          { releaseDateAndTime: { $lte: currentTime } },
          { releaseDateAndTime: undefined },
          { releaseDateAndTime: null }
        ]
      }
    ]
  })
    .select({
      "correctPassword": 0
    })
    .lean();
});

problemSchema.method(
  "addCorrectAnswer",
  async function addCorrectAnswer(user: Types.ObjectId, timestamp: Date) {
    await this.updateOne({
      $push: {
        correctAnswers: { user, timestamp }
      }
    });
  }
);

problemSchema.method("isInActiveContest", async function isInActiveContest() {
  const currentTime = Date.now();
  const activeContests = await Contest.find({
    $and: [
      { startDateAndTime: { $lte: currentTime } },
      { endDateAndTime: { $gte: currentTime } }
    ]
  }).lean();
  for (const activeContest of activeContests) {
    if (activeContest.problems.some((e) => e.problem.equals(this._id))) {
      return true;
    }
  }
  return false;
});

const Problem = model<ProblemInterface, ProblemModel>(
  "Problem",
  problemSchema,
  "problems"
);

export {
  Problem,
  ProblemInterface,
  ProblemModel,
  ProblemCorrectAnswerInterface,
  PopulatedProblemCorrectAnswerInterface,
  PopulatedProblemInterface,
  ProblemPartialPasswordInterface
};
